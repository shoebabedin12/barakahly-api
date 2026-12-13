import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ActivityLogService } from '../activity-log/activity-log.service.js';
import { LaravelValidationException } from '../common/laravel-validation.js';
import {
  CourierApiError,
  PathaoClient,
  SteadfastClient,
} from './courier-clients.js';
import {
  CourierAccount,
  type CourierProvider,
  isCourierProvider,
} from './courier.entities.js';

/** The fields each courier needs. `secret` ones are write-only through the API. */
const FIELDS: Record<
  CourierProvider,
  { key: string; label: string; secret: boolean; max: number }[]
> = {
  steadfast: [
    { key: 'apiKey', label: 'API key', secret: true, max: 255 },
    { key: 'secretKey', label: 'Secret key', secret: true, max: 255 },
  ],
  pathao: [
    { key: 'clientId', label: 'Client ID', secret: false, max: 255 },
    { key: 'clientSecret', label: 'Client secret', secret: true, max: 255 },
    { key: 'username', label: 'Merchant email', secret: false, max: 255 },
    { key: 'password', label: 'Merchant password', secret: true, max: 255 },
    { key: 'storeId', label: 'Pickup store', secret: false, max: 20 },
  ],
};

/** "abcd1234wxyz" -> "••••wxyz", so the admin can tell which key is saved. */
const mask = (value: string) => `••••${value.slice(-4)}`;

/**
 * Settings > Courier: the API credentials for Steadfast and Pathao. They are
 * kept in courier_accounts and never sent back in full - secrets come back
 * masked, and a blank field on save keeps the saved value.
 */
@Injectable()
export class CourierAccountsService {
  constructor(
    @InjectRepository(CourierAccount)
    private readonly accounts: Repository<CourierAccount>,
    private readonly activity: ActivityLogService,
  ) {}

  private async row(provider: CourierProvider) {
    return (
      (await this.accounts.findOneBy({ provider })) ??
      this.accounts.create({
        provider,
        enabled: false,
        credentials: {},
        token: null,
      })
    );
  }

  private present(account: CourierAccount) {
    const credentials = account.credentials ?? {};
    return {
      provider: account.provider,
      enabled: account.enabled,
      configured: FIELDS[account.provider]
        .filter((f) => f.key !== 'storeId')
        .every((f) => !!credentials[f.key]),
      fields: FIELDS[account.provider].map((field) => {
        const value = credentials[field.key] ?? '';
        return {
          key: field.key,
          label: field.label,
          secret: field.secret,
          isSet: !!value,
          // Secrets never leave the server; plain fields are shown as saved.
          value: field.secret ? (value ? mask(value) : '') : value,
        };
      }),
    };
  }

  async list() {
    return Promise.all(
      (['steadfast', 'pathao'] as const).map(async (p) =>
        this.present(await this.row(p)),
      ),
    );
  }

  /** Couriers that are switched on and have their keys, for the booking menu. */
  async enabledProviders(): Promise<CourierProvider[]> {
    return (await this.list())
      .filter((a) => a.enabled && a.configured)
      .map((a) => a.provider);
  }

  async update(rawProvider: string, body: Record<string, unknown>) {
    if (!isCourierProvider(rawProvider))
      throw LaravelValidationException.field('provider', 'Unknown courier.');
    const account = await this.row(rawProvider);
    const credentials = { ...(account.credentials ?? {}) };
    const errors: Record<string, string[]> = {};
    let loginChanged = false;

    for (const field of FIELDS[rawProvider]) {
      const raw = body[field.key];
      if (raw === undefined || raw === null) continue;
      const value = String(raw).trim();
      // Blank keeps a saved secret (the form never receives it back).
      if (field.secret && !value) continue;
      if (value.length > field.max) {
        errors[field.key] = [
          `${field.label} must not be longer than ${field.max} characters.`,
        ];
        continue;
      }
      if (field.key === 'storeId' && value && !/^\d+$/.test(value)) {
        errors[field.key] = ['Choose a pickup store from the list.'];
        continue;
      }
      if (credentials[field.key] !== value && field.key !== 'storeId')
        loginChanged = true;
      if (value) credentials[field.key] = value;
      else delete credentials[field.key];
    }

    const enabled =
      body.enabled === true || body.enabled === 'true' || body.enabled === '1';
    if (enabled) {
      for (const field of FIELDS[rawProvider]) {
        if (field.key !== 'storeId' && !credentials[field.key])
          errors[field.key] = [
            `${field.label} is required to turn this courier on.`,
          ];
      }
    }
    if (Object.keys(errors).length)
      throw new LaravelValidationException(errors);

    account.credentials = credentials;
    account.enabled = enabled;
    // New login details: the cached Pathao token belongs to the old ones.
    if (loginChanged) account.token = null;
    await this.accounts.save(account);
    await this.activity.record(
      'updated',
      { model: 'CourierAccount', id: account.id, label: rawProvider },
      `Updated ${rawProvider === 'steadfast' ? 'Steadfast' : 'Pathao'} courier settings${
        enabled ? '' : ' (turned off)'
      }`,
    );
    return this.present(account);
  }

  /** Calls the courier with the saved keys and reports what happened. */
  async test(rawProvider: string) {
    if (!isCourierProvider(rawProvider))
      throw LaravelValidationException.field('provider', 'Unknown courier.');
    try {
      if (rawProvider === 'steadfast') {
        const balance = await (await this.steadfast(false)).balance();
        return {
          ok: true,
          message: `Connected to Steadfast. Current balance: ৳${balance ?? 0}.`,
        };
      }
      const stores = await (await this.pathao(false)).stores();
      return {
        ok: true,
        message: `Connected to Pathao. ${stores.length} pickup store${stores.length === 1 ? '' : 's'} found.`,
      };
    } catch (error) {
      if (error instanceof CourierApiError)
        return { ok: false, message: error.message };
      throw error;
    }
  }

  async steadfast(requireEnabled = true): Promise<SteadfastClient> {
    const account = await this.row('steadfast');
    const { apiKey, secretKey } = account.credentials ?? {};
    if (!apiKey || !secretKey)
      throw new CourierApiError(
        'Steadfast is not set up yet. Add its API key and secret key in Settings > Courier.',
      );
    if (requireEnabled && !account.enabled)
      throw new CourierApiError(
        'Steadfast is turned off in Settings > Courier.',
      );
    return new SteadfastClient({ apiKey, secretKey });
  }

  async pathao(requireEnabled = true): Promise<PathaoClient> {
    const account = await this.row('pathao');
    const c = account.credentials ?? {};
    if (!c.clientId || !c.clientSecret || !c.username || !c.password)
      throw new CourierApiError(
        'Pathao is not set up yet. Add its client ID, client secret, email and password in Settings > Courier.',
      );
    if (requireEnabled && !account.enabled)
      throw new CourierApiError('Pathao is turned off in Settings > Courier.');
    return new PathaoClient(
      {
        clientId: c.clientId,
        clientSecret: c.clientSecret,
        username: c.username,
        password: c.password,
        storeId: c.storeId,
      },
      account.token,
      async (token) => {
        await this.accounts.update({ provider: 'pathao' }, { token });
      },
    );
  }
}
