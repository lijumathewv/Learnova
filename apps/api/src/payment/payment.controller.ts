import {
  Body,
  Controller,
  Get,
  Inject,
  Param,
  Post,
  Req,
  UseGuards,
} from "@nestjs/common";
import { AccessTokenGuard } from "../auth/access-token.guard";
import { AccountEligibilityGuard } from "../authorization/account-eligibility.guard";
import type { AuthorizationRequest } from "../authorization/authorization-context";
import { PermissionsGuard } from "../authorization/permissions.guard";
import { RolesGuard } from "../authorization/roles.guard";
import { PaymentService } from "./payment.service";
import {
  ProtectedRoute,
  RequirePermissions,
  RequireRoles,
} from "../authorization/authorization.decorators";

@Controller("payments")
@UseGuards(AccessTokenGuard, AccountEligibilityGuard, RolesGuard, PermissionsGuard)
export class PaymentController {
  constructor(@Inject(PaymentService) private readonly payments: PaymentService) {}

  @Get("packages")
  @RequireRoles("STUDENT", "PARENT")
  @RequirePermissions("student:credits:read")
  @ProtectedRoute("payments.packages")
  packages(): Promise<unknown> {
    return this.payments.packages();
  }

  @Post("purchases")
  @RequireRoles("STUDENT", "PARENT")
  @RequirePermissions("student:credits:purchase")
  @ProtectedRoute("payments.purchase")
  initiate(
    @Body() body: unknown,
    @Req() request: AuthorizationRequest,
  ): Promise<unknown> {
    return this.payments.initiate(request, body);
  }

  @Post("purchases/:purchaseId/simulate-confirm")
  @RequireRoles("STUDENT", "PARENT")
  @RequirePermissions("student:credits:purchase")
  @ProtectedRoute("payments.confirm")
  confirm(
    @Param("purchaseId") purchaseId: string,
    @Req() request: AuthorizationRequest,
  ): Promise<unknown> {
    return this.payments.confirm(request, purchaseId);
  }

  @Post("purchases/:purchaseId/allocate")
  @RequireRoles("STUDENT", "PARENT")
  @RequirePermissions("student:credits:purchase")
  @ProtectedRoute("payments.allocate")
  allocate(
    @Param("purchaseId") purchaseId: string,
    @Req() request: AuthorizationRequest,
  ): Promise<unknown> {
    return this.payments.allocate(request, purchaseId);
  }
}
