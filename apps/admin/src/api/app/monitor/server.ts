import type {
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
import { getAppAxios } from '@/utils/axios/instance'

export function getCpuInfoAPI() {
  return getAppAxios().get<AppMonitorServerCpu>({
    url: AppRoutes.MONITOR_SERVER_CPU,
  })
}

export function getMemInfoAPI() {
  return getAppAxios().get<AppMonitorServerMem>({
    url: AppRoutes.MONITOR_SERVER_MEM,
  })
}

export function getOSInfoAPI() {
  return getAppAxios().get<AppMonitorServerOs>({
    url: AppRoutes.MONITOR_SERVER_OS,
  })
}

export function getSysInfoAPI() {
  return getAppAxios().get<AppMonitorServerSystem>({
    url: AppRoutes.MONITOR_SERVER_SYS,
  })
}

export function getDiskInfoAPI() {
  return getAppAxios().get<AppMonitorServerDisk[]>({
    url: AppRoutes.MONITOR_SERVER_DISK,
  })
}

export function getBatteryInfoAPI() {
  return getAppAxios().get<AppMonitorServerBattery>({
    url: AppRoutes.MONITOR_SERVER_BATTERY,
  })
}

export function getTimeInfoAPI() {
  return getAppAxios().get<AppMonitorServerTime>({
    url: AppRoutes.MONITOR_SERVER_TIME,
  })
}

export function getNetworkInfoAPI() {
  return getAppAxios().get<AppMonitorServerNetwork>({
    url: AppRoutes.MONITOR_SERVER_NETWORK,
  })
}
