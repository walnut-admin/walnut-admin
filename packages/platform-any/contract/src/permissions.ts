/**
 * 权限码契约（C3：权限码上收）。
 *
 * 这里的每个值都是**服务端真实执行**的权限串 —— 来源是带权限执行点的 controller
 * 里的 `@WalnutAdminDecoratorHasPermission(...)`，加上 `app:key:read`
 * （`AppKeyCurrentGuard` 走 `SetMetadata` 的同源权限元数据）。
 * 实扫口径与死常量判定以 `pnpm walnut contract:permissions` 的输出为准（不在此写死数量）。
 *
 * 三条纪律：
 */

/** 深度拍平嵌套常量的叶子联合（值都是字符串字面量） */
type Leaves<T> = T extends string ? T : Leaves<T[keyof T]>

// ─── system:* ────────────────────────────────────────────────────────────────

export const SystemPermissions = {
  USER: {
    CREATE: 'system:user:create',
    READ: 'system:user:read',
    UPDATE: 'system:user:update',
    DELETE: 'system:user:delete',
    LIST: 'system:user:list',
    /** 本人改资料（`user.me.controller`；角色/菜单仍挂在 `system:*` 域下） */
    UPDATE_PROFILE: 'system:user:updateProfile',
    DEVICE: {
      LIST: 'system:user:device:list',
      UPDATE_NAME: 'system:user:device:updateName',
      FORCE_QUIT: 'system:user:device:forceQuit',
      LOCK: 'system:user:device:lock',
      UNLOCK: 'system:user:device:unlock',
    },
    /** 管理员重置某用户的锁屏（只解锁 + 清计次，不读不碰 hash） */
    LOCK: {
      RESET: 'system:user:lock:reset',
    },
    PASS: {
      UPDATE: 'system:user:pass:update',
      CLEAR: 'system:user:pass:clear',
    },
    MFA_TOTP: {
      UPDATE_STATUS: 'system:user:mfa:totp:updateStatus',
    },
  },

  ROLE: {
    CREATE: 'system:role:create',
    READ: 'system:role:read',
    UPDATE: 'system:role:update',
    LIST: 'system:role:list',
  },

  MENU: {
    CREATE: 'system:menu:create',
    READ: 'system:menu:read',
    UPDATE: 'system:menu:update',
    DELETE: 'system:menu:delete',
    LIST: 'system:menu:list',
  },

  DEPT: {
    CREATE: 'system:dept:create',
    READ: 'system:dept:read',
    UPDATE: 'system:dept:update',
    DELETE: 'system:dept:delete',
    LIST: 'system:dept:list',
  },

  POST: {
    CREATE: 'system:post:create',
    READ: 'system:post:read',
    UPDATE: 'system:post:update',
    DELETE: 'system:post:delete',
    LIST: 'system:post:list',
  },

  EMPLOYEE: {
    CREATE: 'system:employee:create',
    READ: 'system:employee:read',
    UPDATE: 'system:employee:update',
    DELETE: 'system:employee:delete',
    LIST: 'system:employee:list',
  },

  DICT: {
    TYPE: {
      CREATE: 'system:dict:type:create',
      READ: 'system:dict:type:read',
      UPDATE: 'system:dict:type:update',
      DELETE: 'system:dict:type:delete',
      LIST: 'system:dict:type:list',
    },
    DATA: {
      CREATE: 'system:dict:data:create',
      READ: 'system:dict:data:read',
      UPDATE: 'system:dict:data:update',
      DELETE: 'system:dict:data:delete',
      DELETE_MANY: 'system:dict:data:deleteMany',
      LIST: 'system:dict:data:list',
    },
  },

  LANG: {
    CREATE: 'system:lang:create',
    READ: 'system:lang:read',
    UPDATE: 'system:lang:update',
    LIST: 'system:lang:list',
  },

  LOCALE: {
    CREATE: 'system:locale:create',
    READ: 'system:locale:read',
    UPDATE: 'system:locale:update',
    DELETE: 'system:locale:delete',
    DELETE_MANY: 'system:locale:deleteMany',
    LIST: 'system:locale:list',
  },

  LOG: {
    AUTH: {
      DELETE: 'system:log:auth:delete',
      DELETE_MANY: 'system:log:auth:deleteMany',
      LIST: 'system:log:auth:list',
    },
    OPERATE: {
      READ: 'system:log:operate:read',
      LIST: 'system:log:operate:list',
      GET_SNAPSHOT: 'system:log:operate:getSnapshot',
      GET_DEVICE: 'system:log:operate:getDevice',
    },
  },

  DEVICE: {
    READ: 'system:device:read',
    LIST: 'system:device:list',
    GET_CURRENT_USER: 'system:device:getCurrentUser',
    GET_HISTORY_USERS: 'system:device:getHistoryUsers',
    LOCK: 'system:device:lock',
    UNLOCK: 'system:device:unlock',
    BAN: 'system:device:ban',
    UNBAN: 'system:device:unban',
  },

  DELETED: {
    READ: 'system:deleted:read',
    LIST: 'system:deleted:list',
    DELETE_MANY: 'system:deleted:deleteMany',
    RECOVER: 'system:deleted:recover',
    RECOVER_MINE: 'system:deleted:recover:mine',
  },

  /**
   * 端级认证策略（`auth_client_policy`）管理面。
   * 不复用 `app:setting:update`：策略是系统级安全配置，能改站点设置不等于能关
   * 设备 / 签名 / 停用整端。
   */
  AUTH: {
    POLICY: {
      LIST: 'system:auth:policy:list',
      READ: 'system:auth:policy:read',
      UPDATE: 'system:auth:policy:update',
    },
  },
  /**
   * 内部有类型策略中心（ADR 0045 Phase 0）：目录 / 有效值 / 历史 / 仿真 / 模式 /
   * 例外视图与受控更新 / 回滚。独立于 app:setting:update —— 能改站点设置不等于能改
   * 安全策略或回滚历史。
   */
  POLICY_CENTER: {
    LIST: 'system:policy-center:list',
    READ: 'system:policy-center:read',
    UPDATE: 'system:policy-center:update',
    SIMULATE: 'system:policy-center:simulate',
    ROLLBACK: 'system:policy-center:rollback',
  },
} as const

// ─── app:* ───────────────────────────────────────────────────────────────────

export const AppPermissions = {
  SETTING: {
    CREATE: 'app:setting:create',
    READ: 'app:setting:read',
    UPDATE: 'app:setting:update',
    LIST: 'app:setting:list',
    CACHE_REFRESH: 'app:setting:cache:refresh',
  },

  MONITOR: {
    CACHE: {
      LIST: 'app:monitor:cache:list',
      READ: 'app:monitor:cache:read',
      DELETE: 'app:monitor:cache:delete',
      CLEAR: 'app:monitor:cache:clear',
    },
    SERVER: {
      CPU: 'app:monitor:server:cpu',
      MEMORY: 'app:monitor:server:memory',
      OS: 'app:monitor:server:os',
      SYSTEM: 'app:monitor:server:system',
      DISK: 'app:monitor:server:disk',
      BATTERY: 'app:monitor:server:battery',
      TIME: 'app:monitor:server:time',
      NETWORK: 'app:monitor:server:network',
    },
    USER: {
      LIST: 'app:monitor:user:list',
      READ: 'app:monitor:user:read',
      FORCE_QUIT: 'app:monitor:user:forceQuit',
    },
  },

  LOGGER: {
    LIST: 'app:logger:list',
    READ: 'app:logger:read',
  },

  KEY: {
    READ: 'app:key:read',
  },

  SHARED: {
    ALI: {
      STS: 'app:shared:ali:sts',
    },
    AREA: {
      CHILDREN_LIST: 'app:shared:area:children:list',
      FEEDBACK_LIST: 'app:shared:area:feedback:list',
    },
    /**
     * 厂商密钥（当前 vendor.baidu AK；`GET /auth/keys` 的 `B` 为 RSA 信封）。
     * 独立于 `app:key:read`（那是 `/app/key/current/:type` 的服务端应用密钥公开面）：
     * 读公钥不等于可读厂商密钥。权限码 realm 中立；授予走 realm 内菜单/角色。
     */
    VENDOR: {
      KEYS: 'app:shared:vendor:keys',
    },
  },

  HEALTH: {
    NETWORK: 'app:health:network',
    POSTGRES: 'app:health:postgres',
    MEMORY_HEAP: 'app:health:memory-heap',
    MEMORY_RSS: 'app:health:memory-rss',
    DISK: 'app:health:disk',
  },
} as const

/** `system:*` 权限码联合 */
export type SystemPermission = Leaves<typeof SystemPermissions>
/** `app:*` 权限码联合 */
export type AppPermission = Leaves<typeof AppPermissions>
/** 全量权限码联合（前后端共享的封闭值集） */
export type Permission = SystemPermission | AppPermission
