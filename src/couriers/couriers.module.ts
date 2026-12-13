import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AdminAuthModule } from '../admin-auth/admin-auth.module.js';
import { Order } from '../orders/order.entity.js';
import { OrdersModule } from '../orders/orders.module.js';
import { CourierAccountsService } from './courier-accounts.service.js';
import {
  CourierAccount,
  CourierFraudCheck,
  PhoneBlock,
} from './courier.entities.js';
import { CouriersController } from './couriers.controller.js';
import { CouriersService } from './couriers.service.js';
import { FraudService } from './fraud.service.js';

/** Steadfast / Pathao booking and status sync, COD risk and the phone blocklist. */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      Order,
      CourierAccount,
      PhoneBlock,
      CourierFraudCheck,
    ]),
    OrdersModule,
    AdminAuthModule,
  ],
  controllers: [CouriersController],
  providers: [CourierAccountsService, CouriersService, FraudService],
})
export class CouriersModule {}
