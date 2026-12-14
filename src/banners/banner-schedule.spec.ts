import { describe, expect, it } from 'vitest';
import { parseBannerForm } from '../store-admin/store-admin.services.js';
import { isBannerInSchedule } from './banner.entity.js';

describe('banner schedule', () => {
  const now = new Date('2026-12-14T10:00:00Z');
  const at = (iso: string) => new Date(iso);

  it('shows banners with no schedule', () => {
    expect(isBannerInSchedule({ startsAt: null, endsAt: null }, now)).toBe(
      true,
    );
  });

  it('hides a banner before its start and from its end on', () => {
    expect(
      isBannerInSchedule(
        { startsAt: at('2026-12-14T11:00:00Z'), endsAt: null },
        now,
      ),
    ).toBe(false);
    expect(
      isBannerInSchedule(
        { startsAt: null, endsAt: at('2026-12-14T10:00:00Z') },
        now,
      ),
    ).toBe(false);
    expect(
      isBannerInSchedule(
        {
          startsAt: at('2026-12-14T09:00:00Z'),
          endsAt: at('2026-12-14T10:00:01Z'),
        },
        now,
      ),
    ).toBe(true);
  });

  it('parses blank times as no limit and rejects an end before the start', () => {
    const form = parseBannerForm({ title: 'Sale', startsAt: '', endsAt: ' ' });
    expect(form.startsAt).toBeNull();
    expect(form.endsAt).toBeNull();

    const timed = parseBannerForm({
      title: 'Sale',
      startsAt: '2026-12-14T04:00:00.000Z',
      endsAt: '2026-12-20T18:00:00.000Z',
    });
    expect(timed.endsAt?.toISOString()).toBe('2026-12-20T18:00:00.000Z');

    expect(() =>
      parseBannerForm({
        title: 'Sale',
        startsAt: '2026-12-20T00:00:00Z',
        endsAt: '2026-12-19T00:00:00Z',
      }),
    ).toThrow();
    expect(() =>
      parseBannerForm({ title: 'Sale', endsAt: 'not a date' }),
    ).toThrow();
  });
});
