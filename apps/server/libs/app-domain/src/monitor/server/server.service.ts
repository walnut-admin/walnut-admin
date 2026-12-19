import { Injectable, Logger } from '@nestjs/common'
import omit from 'lodash/omit.js'

import * as systemInfo from 'systeminformation'

@Injectable()
export class AppMonitorServerService {
  private readonly logger = new Logger(AppMonitorServerService.name)

  constructor() {}

  async cpu() {
    this.logger.log('Getting cpu info...')

    const res = await systemInfo.cpu()

    return {
      cores: res.cores,
      brand: res.brand,
      speed: res.speed,
      manufacturer: res.manufacturer,
    }
  }

  async memory() {
    this.logger.log('Getting memory info...')

    const res = await systemInfo.mem()

    return {
      total: res.total,
      free: res.free,
      used: res.used,
      available: res.available,
    }
  }

  async os() {
    this.logger.log('Getting os info...')

    const res = await systemInfo.osInfo()

    return {
      hostname: res.hostname,
      arch: res.arch,
      distro: res.distro,
      platform: res.platform,
    }
  }

  async system() {
    this.logger.log('Getting system info...')

    const res = await systemInfo.system()

    return {
      manufacturer: res.manufacturer,
      model: res.model,
      version: res.version,
      uuid: res.uuid,
    }
  }

  async disk() {
    this.logger.log('Getting disk info...')

    const res = await systemInfo.diskLayout()

    return res.map((disk) => ({
      name: disk.name,
      size: disk.size,
      device: disk.device,
      type: disk.type,
    }))
  }

  async battery() {
    this.logger.log('Getting battery info...')

    // systeminformation 6：battery() 由单对象改为「每块电池一项」的数组（无电池为 []）。
    // DTO 仍只投影首块电池；无电池时回落 v5 的 0 值口径，保持既有 wire 形状。
    const [res] = await systemInfo.battery()

    return {
      voltage: res?.voltage ?? 0,
      designedCapacity: res?.designedCapacity ?? 0,
      currentCapacity: res?.currentCapacity ?? 0,
      percent: res?.percent ?? 0,
    }
  }

  async time() {
    this.logger.log('Getting time info...')

    // systeminformation 6：time() 改为异步（v5 同步返回对象）。
    const res = await systemInfo.time()

    // v6 的 time() 在平台不支持时返回 null；DTO 需要稳定对象，回落本机时钟与空时区（保持 wire 形状）。
    return (
      res ?? {
        current: Date.now(),
        uptime: 0,
        timezone: '',
        timezoneName: '',
      }
    )
  }

  async network() {
    this.logger.log('Getting network info...')

    const res = await systemInfo.networkInterfaces()

    const formatted = omit(
      res.map((i) => Object.assign({}, i, { netSpeed: i.speed })).find((i) => i.default),
      ['speed', 'default'],
    )

    return {
      iface: formatted.iface,
      ip4: formatted.ip4,
      mac: formatted.mac,
      netSpeed: formatted.netSpeed!,
    }
  }
}
