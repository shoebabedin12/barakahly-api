import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Put,
  Query,
  UnprocessableEntityException,
  UseGuards,
} from '@nestjs/common';
import { AdminJwtGuard } from '../admin-auth/guards/admin-jwt.guard.js';
import { pageNumber } from '../store-admin/admin-page.js';
import { CourierAccountsService } from './courier-accounts.service.js';
import { CourierApiError } from './courier-clients.js';
import { CouriersService } from './couriers.service.js';
import { FraudService } from './fraud.service.js';

type JsonBody = Record<string, unknown>;

/** Admin: courier settings, booking, parcel status, COD risk and the phone blocklist. */
@Controller('api/v1/admin/couriers')
@UseGuards(AdminJwtGuard)
export class CouriersController {
  constructor(
    private readonly accounts: CourierAccountsService,
    private readonly couriers: CouriersService,
    private readonly fraud: FraudService,
  ) {}

  // Settings > Courier
  @Get('accounts')
  listAccounts() {
    return this.accounts.list();
  }

  @Put('accounts/:provider')
  updateAccount(@Param('provider') provider: string, @Body() body: JsonBody) {
    return this.accounts.update(provider, body ?? {});
  }

  @Post('accounts/:provider/test')
  @HttpCode(200)
  testAccount(@Param('provider') provider: string) {
    return this.accounts.test(provider);
  }

  // Pathao's own location lists, for its booking form
  @Get('pathao/stores')
  pathaoStores() {
    return this.couriers.pathaoLocations('stores');
  }

  @Get('pathao/cities')
  pathaoCities() {
    return this.couriers.pathaoLocations('cities');
  }

  @Get('pathao/cities/:id/zones')
  pathaoZones(@Param('id', ParseIntPipe) id: number) {
    return this.couriers.pathaoLocations('zones', id);
  }

  @Get('pathao/zones/:id/areas')
  pathaoAreas(@Param('id', ParseIntPipe) id: number) {
    return this.couriers.pathaoLocations('areas', id);
  }

  // One order
  @Get('orders/:id')
  panel(@Param('id', ParseIntPipe) id: number) {
    return this.couriers.panel(id);
  }

  @Post('orders/:id/book')
  @HttpCode(200)
  book(@Param('id', ParseIntPipe) id: number, @Body() body: JsonBody) {
    return this.couriers.book(id, body ?? {});
  }

  @Post('orders/:id/refresh')
  @HttpCode(200)
  refresh(@Param('id', ParseIntPipe) id: number) {
    return this.couriers.refresh(id);
  }

  @Post('orders/:id/unlink')
  @HttpCode(200)
  unlink(@Param('id', ParseIntPipe) id: number) {
    return this.couriers.unlink(id);
  }

  @Post('bulk-book')
  @HttpCode(200)
  bulkBook(@Body() body: JsonBody) {
    return this.couriers.bulkBook(body ?? {});
  }

  // COD risk for a page of orders: ?ids=1,2,3
  @Get('risk')
  risk(@Query('ids') ids?: string) {
    return this.fraud.assess(
      (ids ?? '').split(',').map((id) => Number.parseInt(id, 10)),
    );
  }

  @Post('fraud-check')
  @HttpCode(200)
  async fraudCheck(@Body() body: JsonBody) {
    try {
      return await this.fraud.courierCheck(
        body?.phone,
        body?.provider,
        body?.force === true,
      );
    } catch (error) {
      if (error instanceof CourierApiError)
        throw new UnprocessableEntityException({ message: error.message });
      throw error;
    }
  }

  // Phone blocklist
  @Get('blocklist')
  blocklist(@Query('page') page?: string, @Query('search') search?: string) {
    return this.fraud.listBlocks(pageNumber(page), search);
  }

  @Post('blocklist')
  addBlock(@Body() body: JsonBody) {
    return this.fraud.saveBlock(body ?? {});
  }

  @Patch('blocklist/:id')
  updateBlock(@Param('id', ParseIntPipe) id: number, @Body() body: JsonBody) {
    return this.fraud.updateBlock(id, body ?? {});
  }

  @Delete('blocklist/:id')
  @HttpCode(204)
  async removeBlock(@Param('id', ParseIntPipe) id: number) {
    await this.fraud.removeBlock(id);
  }
}
