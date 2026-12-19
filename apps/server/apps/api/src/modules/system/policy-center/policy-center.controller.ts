import type { IPolicyCenterActor, IPolicyCenterSimulateInput } from '@walnut-server/auth'
import type { WalnutTxContext } from '@walnut-server/db'
import type { IWalnutAdminAccessTokenPayload, IWalnutAdminPolicyCenterMode } from '@walnut/contract'
import { Body, Controller, Get, HttpCode, HttpStatus, Patch, Post, Query } from '@nestjs/common'
import { ApiParam, ApiQuery, ApiTags } from '@nestjs/swagger'
import { PolicyCenterService } from '@walnut-server/auth'
import { WalnutTx, WalnutTxSession } from '@walnut-server/db'
import { WalnutAdminDecoratorParamUuid } from '@walnut-server/decorators/params'
import { ApiWalnutOkResponse } from '@walnut-server/decorators/swagger/response.decorator'
import { WalnutAdminExceptionRequestDataError } from '@walnut-server/exceptions/base/400'
import {
  RequireRealm,
  WalnutAdminDecoratorHasPermission,
  WalnutAdminDecoratorUser,
  WalnutAdminDecoratorVisitorDeny,
  WalnutAdminGuardRequireSensitive,
} from '@walnut-server/guards'
import {
  WalnutAdminConstSecurityLevel,
  WalnutAdminConstSecuritySensitiveType,
} from '@walnut-server/security'
import { Realm, SystemPermissions, SystemRoutes } from '@walnut/contract'
import { plainToInstance } from 'class-transformer'
import {
  PolicyCenterDTOCatalogResponse,
  PolicyCenterDTOEffectiveResponse,
  PolicyCenterDTOExceptionsResponse,
  PolicyCenterDTOFamilyUpdateRequest,
  PolicyCenterDTOModeUpdateRequest,
  PolicyCenterDTORevisionListResponse,
  PolicyCenterDTORevisionMutationResponse,
  PolicyCenterDTORevisionView,
  PolicyCenterDTORollbackRequest,
  PolicyCenterDTOSimulateRequest,
  PolicyCenterDTOSimulationResponse,
} from './dto/policy-center.dto'

function actorOf(user: IWalnutAdminAccessTokenPayload): IPolicyCenterActor {
  return {
    userId: user.userId,
    userName: user.userName,
    realm: user.realm,
  }
}

function optionalQueryString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

function optionalQueryInteger(value: unknown, field: string): number | undefined {
  const raw = optionalQueryString(value)
  if (raw === undefined) return undefined
  if (!/^-?\d+$/.test(raw)) {
    throw new WalnutAdminExceptionRequestDataError(`${field} 必须是整数`)
  }
  const parsed = Number(raw)
  if (!Number.isSafeInteger(parsed)) {
    throw new WalnutAdminExceptionRequestDataError(`${field} 超出安全整数范围`)
  }
  return parsed
}

/**
 * 内部有类型策略中心 admin API（ADR 0045 Phase 0）。
 *
 * - 权限独立：`system:policy-center:{list,read,update,simulate,rollback}`；
 * - 全部端点 `@RequireRealm(admin)` + `VisitorDeny`（visitor 的只读后缀白名单会放行 :list/:read）；
 * - 写端点带 `@WalnutTx()`：service 使用 `ctx.em` 写权威值 / revision / mode，
 *   缓存投影刷新 / 审计走 after-commit；
 * - simulate 只读、不写库、不改缓存，复用 `auth-policy.resolver` 纯函数。
 */
@Controller(SystemRoutes.POLICY_CENTER)
@ApiTags('system/policy-center')
@RequireRealm(Realm.ADMIN)
export class PolicyCenterController {
  constructor(private readonly policyCenterService: PolicyCenterService) {}

  @Get('catalog')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorHasPermission(SystemPermissions.POLICY_CENTER.LIST)
  @ApiWalnutOkResponse({
    description: 'policy family catalog (descriptors / boundary classes / owners / constraints)',
    DTO: PolicyCenterDTOCatalogResponse,
  })
  @WalnutAdminDecoratorVisitorDeny()
  async catalog() {
    return plainToInstance(PolicyCenterDTOCatalogResponse, this.policyCenterService.getCatalog())
  }

  @Get('effective')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorHasPermission(SystemPermissions.POLICY_CENTER.LIST)
  @ApiQuery({ name: 'key', required: false, description: 'filter by policy key' })
  @ApiQuery({ name: 'realm', required: false, description: 'filter client-policy by realm' })
  @ApiQuery({
    name: 'clientType',
    required: false,
    description: 'filter client-policy by clientType',
  })
  @ApiWalnutOkResponse({
    description: 'unified effective values with source / version / readFailed / mode',
    DTO: PolicyCenterDTOEffectiveResponse,
  })
  @WalnutAdminDecoratorVisitorDeny()
  async effective(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @Query('key') key?: string,
    @Query('realm') realm?: string,
    @Query('clientType') clientType?: string,
  ) {
    const result = await this.policyCenterService.getEffective(
      {
        ...(optionalQueryString(key) === undefined ? {} : { key: optionalQueryString(key)! }),
        ...(optionalQueryString(realm) === undefined ? {} : { realm: optionalQueryString(realm)! }),
        ...(optionalQueryString(clientType) === undefined
          ? {}
          : { clientType: optionalQueryString(clientType)! }),
      },
      undefined,
      actorOf(user),
    )
    return plainToInstance(PolicyCenterDTOEffectiveResponse, result)
  }

  @Get('exceptions')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorHasPermission(SystemPermissions.POLICY_CENTER.LIST)
  @ApiWalnutOkResponse({
    description: 'read-only time-bound exceptions with active / expired status',
    DTO: PolicyCenterDTOExceptionsResponse,
  })
  @WalnutAdminDecoratorVisitorDeny()
  async exceptions() {
    return plainToInstance(
      PolicyCenterDTOExceptionsResponse,
      this.policyCenterService.listExceptions(),
    )
  }

  @Get('revisions')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorHasPermission(SystemPermissions.POLICY_CENTER.LIST)
  @ApiQuery({ name: 'policyKey', required: false })
  @ApiQuery({ name: 'scopeKey', required: false })
  @ApiQuery({ name: 'kind', required: false })
  @ApiQuery({ name: 'actorId', required: false })
  @ApiQuery({ name: 'from', required: false })
  @ApiQuery({ name: 'to', required: false })
  @ApiQuery({ name: 'page', required: false })
  @ApiQuery({ name: 'pageSize', required: false })
  @ApiWalnutOkResponse({
    description: 'append-only policy revisions (paged, bounded)',
    DTO: PolicyCenterDTORevisionListResponse,
  })
  @WalnutAdminDecoratorVisitorDeny()
  async revisions(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @Query('policyKey') policyKey?: string,
    @Query('scopeKey') scopeKey?: string,
    @Query('kind') kind?: string,
    @Query('actorId') actorId?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    const result = await this.policyCenterService.listRevisions(
      {
        ...(optionalQueryString(policyKey) === undefined
          ? {}
          : { policyKey: optionalQueryString(policyKey)! }),
        ...(optionalQueryString(scopeKey) === undefined
          ? {}
          : { scopeKey: optionalQueryString(scopeKey)! }),
        ...(optionalQueryString(kind) === undefined ? {} : { kind: optionalQueryString(kind)! }),
        ...(optionalQueryString(actorId) === undefined
          ? {}
          : { actorId: optionalQueryString(actorId)! }),
        ...(optionalQueryString(from) === undefined ? {} : { from: optionalQueryString(from)! }),
        ...(optionalQueryString(to) === undefined ? {} : { to: optionalQueryString(to)! }),
        ...(optionalQueryInteger(page, 'page') === undefined
          ? {}
          : { page: optionalQueryInteger(page, 'page')! }),
        ...(optionalQueryInteger(pageSize, 'pageSize') === undefined
          ? {}
          : { pageSize: optionalQueryInteger(pageSize, 'pageSize')! }),
      },
      actorOf(user),
    )
    return plainToInstance(PolicyCenterDTORevisionListResponse, result)
  }

  @Get('revisions/:id')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorHasPermission(SystemPermissions.POLICY_CENTER.READ)
  @ApiParam({ name: 'id', required: true, description: 'revision uuid' })
  @ApiWalnutOkResponse({
    description: 'single revision with computed before/after diff',
    DTO: PolicyCenterDTORevisionView,
  })
  @WalnutAdminDecoratorVisitorDeny()
  async revision(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutAdminDecoratorParamUuid('id') id: string,
  ) {
    return plainToInstance(
      PolicyCenterDTORevisionView,
      await this.policyCenterService.getRevision(id, actorOf(user)),
    )
  }

  @Post('simulate')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorHasPermission(SystemPermissions.POLICY_CENTER.SIMULATE)
  @ApiWalnutOkResponse({
    description: 'dry-run draft policies against matrix / samples (no DB or cache writes)',
    DTO: PolicyCenterDTOSimulationResponse,
  })
  @WalnutAdminDecoratorVisitorDeny()
  async simulate(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @Body() payload: PolicyCenterDTOSimulateRequest,
  ) {
    const arrayFields = [
      'clientPolicies',
      'appSettings',
      'loginEntries',
      'registrations',
      'obligations',
      'mfa',
      'qrConfirmations',
    ] as const
    for (const field of arrayFields) {
      const value = payload[field]
      if (value !== undefined && !Array.isArray(value)) {
        throw new WalnutAdminExceptionRequestDataError(`${field} 必须是数组`)
      }
    }
    const input: IPolicyCenterSimulateInput = {
      ...(typeof payload.matrix === 'boolean' ? { matrix: payload.matrix } : {}),
      ...(Array.isArray(payload.clientPolicies)
        ? { clientPolicies: payload.clientPolicies as IPolicyCenterSimulateInput['clientPolicies'] }
        : {}),
      ...(Array.isArray(payload.appSettings)
        ? { appSettings: payload.appSettings as IPolicyCenterSimulateInput['appSettings'] }
        : {}),
      ...(Array.isArray(payload.loginEntries)
        ? { loginEntries: payload.loginEntries as IPolicyCenterSimulateInput['loginEntries'] }
        : {}),
      ...(Array.isArray(payload.registrations)
        ? { registrations: payload.registrations as IPolicyCenterSimulateInput['registrations'] }
        : {}),
      ...(Array.isArray(payload.obligations)
        ? { obligations: payload.obligations as IPolicyCenterSimulateInput['obligations'] }
        : {}),
      ...(Array.isArray(payload.mfa)
        ? { mfa: payload.mfa as IPolicyCenterSimulateInput['mfa'] }
        : {}),
      ...(Array.isArray(payload.qrConfirmations)
        ? {
            qrConfirmations:
              payload.qrConfirmations as IPolicyCenterSimulateInput['qrConfirmations'],
          }
        : {}),
      ...(typeof payload.capabilities === 'boolean' ? { capabilities: payload.capabilities } : {}),
      ...(payload.observation !== undefined &&
      payload.observation !== null &&
      typeof payload.observation === 'object'
        ? { observation: payload.observation as IPolicyCenterSimulateInput['observation'] }
        : {}),
    }
    return plainToInstance(
      PolicyCenterDTOSimulationResponse,
      await this.policyCenterService.simulate(input, actorOf(user)),
    )
  }

  @Patch('app-settings')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorHasPermission(SystemPermissions.POLICY_CENTER.UPDATE)
  @WalnutTx()
  @ApiWalnutOkResponse({
    description: 'update a bounded policy family value (schema validated + CAS + revision + audit)',
    DTO: PolicyCenterDTORevisionMutationResponse,
  })
  @WalnutAdminGuardRequireSensitive({
    level: WalnutAdminConstSecurityLevel.ADMIN_CRITICAL,
    type: WalnutAdminConstSecuritySensitiveType.USER_ADMIN_MANAGE,
    allowChoose: true,
  })
  @WalnutAdminDecoratorVisitorDeny()
  async updateFamilyValue(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutTxSession() ctx: WalnutTxContext,
    @Body() payload: PolicyCenterDTOFamilyUpdateRequest,
  ) {
    const result = await this.policyCenterService.updateFamilyValue({
      key: payload.key,
      value: payload.value,
      expectedVersion: payload.expectedVersion,
      reason: payload.reason,
      actor: actorOf(user),
      em: ctx.em,
    })
    return plainToInstance(PolicyCenterDTORevisionMutationResponse, result)
  }

  @Patch('modes')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorHasPermission(SystemPermissions.POLICY_CENTER.UPDATE)
  @WalnutTx()
  @ApiWalnutOkResponse({
    description: 'update observe / enforce mode for a policy family (observe requires expiresAt)',
    DTO: PolicyCenterDTORevisionMutationResponse,
  })
  @WalnutAdminGuardRequireSensitive({
    level: WalnutAdminConstSecurityLevel.ADMIN_CRITICAL,
    type: WalnutAdminConstSecuritySensitiveType.USER_ADMIN_MANAGE,
    allowChoose: true,
  })
  @WalnutAdminDecoratorVisitorDeny()
  async updateMode(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutTxSession() ctx: WalnutTxContext,
    @Body() payload: PolicyCenterDTOModeUpdateRequest,
  ) {
    const result = await this.policyCenterService.updateMode({
      policyKey: payload.policyKey,
      ...(payload.scope === undefined || payload.scope === null ? {} : { scope: payload.scope }),
      mode: payload.mode as IWalnutAdminPolicyCenterMode,
      expiresAt: payload.expiresAt ?? null,
      expectedVersion: payload.expectedVersion,
      reason: payload.reason,
      actor: actorOf(user),
      em: ctx.em,
    })
    return plainToInstance(PolicyCenterDTORevisionMutationResponse, result)
  }

  @Post('rollback')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorHasPermission(SystemPermissions.POLICY_CENTER.ROLLBACK)
  @WalnutTx()
  @ApiWalnutOkResponse({
    description: 'roll back a revision (same validation / audit / cache invalidation as update)',
    DTO: PolicyCenterDTORevisionMutationResponse,
  })
  @WalnutAdminGuardRequireSensitive({
    level: WalnutAdminConstSecurityLevel.ADMIN_CRITICAL,
    type: WalnutAdminConstSecuritySensitiveType.USER_ADMIN_MANAGE,
    allowChoose: true,
  })
  @WalnutAdminDecoratorVisitorDeny()
  async rollback(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutTxSession() ctx: WalnutTxContext,
    @Body() payload: PolicyCenterDTORollbackRequest,
  ) {
    const result = await this.policyCenterService.rollback({
      revisionId: payload.revisionId,
      ...(payload.target === undefined ? {} : { target: payload.target }),
      expectedVersion: payload.expectedVersion,
      reason: payload.reason,
      actor: actorOf(user),
      em: ctx.em,
    })
    return plainToInstance(PolicyCenterDTORevisionMutationResponse, result)
  }
}
