import type {
  ApiPath,
  AppMonitorServerBattery,
  AppMonitorServerCpu,
  AppMonitorServerDisk,
  AppMonitorServerMem,
  AppMonitorServerNetwork,
  AppMonitorServerOs,
  AppMonitorServerSystem,
  AppMonitorServerTime,
} from '@walnut/api-types'
import { AppRoutes } from '@walnut/contract'
import { getAppAxios } from '@/utils/http/instance'

export function getCpuInfoAPI() {
  return getAppAxios().get<AppMonitorServerCpu>({
    url: AppRoutes.MONITOR_SERVER_CPU satisfies ApiPath,
  })
}

export function getMemInfoAPI() {
  return getAppAxios().get<AppMonitorServerMem>({
    url: AppRoutes.MONITOR_SERVER_MEM satisfies ApiPath,
  })
}

export function getOSInfoAPI() {
  return getAppAxios().get<AppMonitorServerOs>({
    url: AppRoutes.MONITOR_SERVER_OS satisfies ApiPath,
  })
}

export function getSysInfoAPI() {
  return getAppAxios().get<AppMonitorServerSystem>({
    url: AppRoutes.MONITOR_SERVER_SYS satisfies ApiPath,
  })
}

export function getDiskInfoAPI() {
  return getAppAxios().get<AppMonitorServerDisk[]>({
    url: AppRoutes.MONITOR_SERVER_DISK satisfies ApiPath,
  })
}

export function getBatteryInfoAPI() {
  return getAppAxios().get<AppMonitorServerBattery>({
    url: AppRoutes.MONITOR_SERVER_BATTERY satisfies ApiPath,
  })
}

export function getTimeInfoAPI() {
  return getAppAxios().get<AppMonitorServerTime>({
    url: AppRoutes.MONITOR_SERVER_TIME satisfies ApiPath,
  })
}

export function getNetworkInfoAPI() {
  return getAppAxios().get<AppMonitorServerNetwork>({
    url: AppRoutes.MONITOR_SERVER_NETWORK satisfies ApiPath,
  })
}
