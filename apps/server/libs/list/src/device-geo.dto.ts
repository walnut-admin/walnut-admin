/**
 * 设备定位相关 DTO（设备类型 / 经纬度 / 屏幕尺寸 / UA / 硬件 / IP 归属地）。
 *
 * 供设备 / IP 定位相关数据面消费，与列表分页无关。历史文件名是 `shared.dto.ts`（命名漂移，
 * 容易误以为属于列表共享契约），本批只改文件名与引用路径，类名保持不变（类名属于
 * API 面）。
 */
import type { IDeviceTypeConst, IWalnutAdminSharedUserAgent } from '@walnut/contract/domain'
import {
  WalnutAdminDecoratorFieldDate,
  WalnutAdminDecoratorFieldEnum,
  WalnutAdminDecoratorFieldNumber,
  WalnutAdminDecoratorFieldString,
} from '@walnut-server/decorators/field'
import { WalnutAdminDecoratorFieldObject } from '@walnut-server/decorators/field/object.decorator'
import { RealPartialType } from '@walnut-server/utils/dto'
import {
  GEO_COORDINATES_LENGTH,
  GEO_LATITUDE_MAX,
  GEO_LATITUDE_MIN,
  GEO_LONGITUDE_MAX,
  GEO_LONGITUDE_MIN,
} from '@walnut/contract'
import { DeviceTypeConst } from '@walnut/contract/domain'

// C5：设备类型值集上收 `@walnut/contract/domain`（本 DTO 只消费，不持有真源）。
export { DeviceTypeConst, type IDeviceTypeConst } from '@walnut/contract/domain'

export class SharedLngLatDTO {
  @WalnutAdminDecoratorFieldNumber({
    validateOptions: {
      min: GEO_LONGITUDE_MIN,
      max: GEO_LONGITUDE_MAX,
    },
    swaggerOptions: {
      title: 'longitude',
    },
  })
  longitude: number

  @WalnutAdminDecoratorFieldNumber({
    validateOptions: {
      min: GEO_LATITUDE_MIN,
      max: GEO_LATITUDE_MAX,
    },
    swaggerOptions: {
      title: 'latitude',
    },
  })
  latitude: number
}

export class SharedHeightWidthDTO {
  @WalnutAdminDecoratorFieldNumber({
    swaggerOptions: {
      title: 'screen height',
      description: 'screen height in pixels',
    },
  })
  height: number

  @WalnutAdminDecoratorFieldNumber({
    swaggerOptions: {
      title: 'screen width',
      description: 'screen width in pixels',
    },
  })
  width: number
}

export class SharedGeoPointDTO {
  @WalnutAdminDecoratorFieldString({
    swaggerOptions: {
      title: 'geo point type',
    },
  })
  type: string

  @WalnutAdminDecoratorFieldNumber({
    isArray: true,
    arrayOptions: {
      minSize: GEO_COORDINATES_LENGTH,
      maxSize: GEO_COORDINATES_LENGTH,
      unique: true,
    },
    swaggerOptions: {
      title: 'geo point coordinates, longitude and latitude',
      description: 'longitude and latitude, in order of [longitude, latitude]',
    },
  })
  coordinates: number[]
}

// C5/契约收口：形状的纯类型真源在 `@walnut/contract/domain` 的
// `IWalnutAdminSharedUserAgent`（contract 禁止拖 class-validator / swagger 进前端包），
// 本类是 wire 面装饰器壳并 implements 它；类名属于 API 面，保持不变。
export class SharedUserAgentDTO implements IWalnutAdminSharedUserAgent {
  @WalnutAdminDecoratorFieldString({
    swaggerOptions: {
      title: 'operating system',
    },
  })
  os: string

  @WalnutAdminDecoratorFieldString({
    swaggerOptions: {
      title: 'browser',
    },
  })
  browser: string

  @WalnutAdminDecoratorFieldEnum(() => DeviceTypeConst, {
    default: DeviceTypeConst.BOT,
    swaggerOptions: {
      title: 'device type, desktop, mobile, tablet, bot',
      example: DeviceTypeConst.BOT,
    },
  })
  type: IDeviceTypeConst

  @WalnutAdminDecoratorFieldString({
    swaggerOptions: {
      title: 'net work type, get from `navigator.connection.effectiveType`',
    },
  })
  netType: string

  @WalnutAdminDecoratorFieldString({
    swaggerOptions: {
      title: 'platform, get from `navigator.platform`',
    },
  })
  platform: string

  @WalnutAdminDecoratorFieldString({
    swaggerOptions: {
      title: 'Internet Service Provider, get from `https://api.ip.sb/geoip`',
    },
  })
  isp: string
}

export class SharedHardwareDTO {
  @WalnutAdminDecoratorFieldNumber({
    swaggerOptions: {
      title: 'cpu cores',
    },
  })
  cpuCores: number

  @WalnutAdminDecoratorFieldNumber({
    swaggerOptions: {
      title: 'memory',
      description: 'memory in GB',
    },
  })
  memory: number

  @WalnutAdminDecoratorFieldString({
    swaggerOptions: {
      title: 'gpu',
    },
  })
  gpu: string
}

export class SharedLocationDTO {
  @WalnutAdminDecoratorFieldString({
    swaggerOptions: {
      title: 'country',
    },
  })
  country: string

  @WalnutAdminDecoratorFieldString({
    swaggerOptions: {
      title: 'region',
    },
  })
  region: string

  @WalnutAdminDecoratorFieldString({
    swaggerOptions: {
      title: 'city',
    },
  })
  city: string
}

export class SharedTimeDTO {
  // 批 6-A：lastActiveAt 由消费方按实体 updated_at 赋值（响应面字段），去掉
  // `@IsOptional({})` —— 「DTO 不写 ?/!、可选性归装饰器」的硬规矩原本在这里
  // 只剩一个空壳 IsOptional（类型本来就是必填），是自相矛盾的第二个真源。
  @WalnutAdminDecoratorFieldDate({
    swaggerOptions: {
      title: 'last active time',
      required: false,
    },
  })
  lastActiveAt: Date
}

export class SharedIpLocationHistoryDTO {
  @WalnutAdminDecoratorFieldString({
    swaggerOptions: {
      title: 'IP address',
    },
  })
  ip: string

  @WalnutAdminDecoratorFieldObject(RealPartialType(SharedLocationDTO), {
    swaggerOptions: {
      title: 'location information',
    },
  })
  location: SharedLocationDTO

  @WalnutAdminDecoratorFieldNumber({
    swaggerOptions: {
      title: 'timestamp when this IP was recorded',
    },
  })
  timestamp: number
}
