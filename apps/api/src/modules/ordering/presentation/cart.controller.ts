import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../../../platform/http/openapi.js';
import {
  CurrentPrincipal,
  Permission,
  type Principal,
  RequirePermissions,
} from '../../identity/identity.public.js';
import { LaterOrderRules } from '../application/later-order-rules.js';
import { CartService } from '../application/cart.service.js';
import { CheckoutService } from '../application/checkout.service.js';
import {
  AddCartItemDto,
  CartDto,
  QuoteDto,
  QuoteRequestDto,
  UpdateCartItemDto,
  CheckoutWindowsDto,
  CheckoutWindowsQueryDto,
} from './cart.dto.js';

/** The customer's own cart and checkout quote (T-CART-001, T-PRICING-002). */
@ApiTags('orders')
@ApiErrorResponses(400, 401, 403, 404, 409, 422)
@Controller()
@RequirePermissions(Permission.ORDERS_OWN)
export class CartController {
  constructor(
    private readonly carts: CartService,
    private readonly checkout: CheckoutService,
    private readonly later: LaterOrderRules,
  ) {}

  @Get('cart')
  @ApiOperation({ summary: 'My cart, with current catalog data per item' })
  @ApiEnvelopedResponse(CartDto)
  get(@CurrentPrincipal() p: Principal) {
    return this.carts.get(p.userId);
  }

  @Post('cart/items')
  @ApiOperation({
    summary: 'Add an item (409 CART_STORE_MISMATCH for another store unless replaceCart)',
  })
  @ApiEnvelopedResponse(CartDto, { status: 201 })
  add(@CurrentPrincipal() p: Principal, @Body() body: AddCartItemDto) {
    return this.carts.addItem(p.userId, body);
  }

  @Patch('cart/items/:itemId')
  @ApiOperation({ summary: 'Change the quantity of a cart item' })
  @ApiEnvelopedResponse(CartDto)
  update(
    @CurrentPrincipal() p: Principal,
    @Param('itemId', new ParseUUIDPipe()) itemId: string,
    @Body() body: UpdateCartItemDto,
  ) {
    return this.carts.setQuantity(p.userId, itemId, body.quantity);
  }

  @Delete('cart/items/:itemId')
  @ApiOperation({ summary: 'Remove a cart item' })
  @ApiEnvelopedResponse(CartDto)
  remove(@CurrentPrincipal() p: Principal, @Param('itemId', new ParseUUIDPipe()) itemId: string) {
    return this.carts.removeItem(p.userId, itemId);
  }

  @Delete('cart')
  @ApiOperation({ summary: 'Empty my cart' })
  @ApiEnvelopedResponse(CartDto)
  async clear(@CurrentPrincipal() p: Principal) {
    await this.carts.clear(p.userId);
    return this.carts.get(p.userId);
  }

  @Get('checkout/windows')
  @ApiOperation({
    summary: 'Delivery windows a store offers for a later time (T-ORDER-011, D-100, D-101)',
  })
  @ApiEnvelopedResponse(CheckoutWindowsDto)
  windows(@Query() query: CheckoutWindowsQueryDto) {
    return this.later.offered(query.storeId);
  }

  @Post('checkout/quote')
  @HttpCode(201)
  @ApiOperation({
    summary: 'Server-computed quote for my cart and address (valid 5 min by default, D-006)',
  })
  @ApiEnvelopedResponse(QuoteDto, { status: 201 })
  quote(@CurrentPrincipal() p: Principal, @Body() body: QuoteRequestDto) {
    return this.checkout.quote(p.userId, body);
  }
}
