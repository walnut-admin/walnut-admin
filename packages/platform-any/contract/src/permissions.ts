/**
 * 权限码契约（C3：权限码上收）。
 *
 * 这里的每个值都是**服务端真实执行**的权限串 —— 来源是 32 个带权限执行点的 controller
 * （按计划排除 demo / error 演练端点后 30 个）里的 `@WalnutAdminDecoratorHasPermission(...)`，
 * 加上 `app:key:read`（`AppKeyCurrentGuard` 走 `SetMetadata` 的同源权限元数据）。
 * 实扫口径：128 个唯一串 → 排除 demo / error 6 个与死常量 6 个后收 116 个。
 *
 * 三条纪律：
 *
 * 1. **值零变更**：本模块只换真源，不改任何既有权限串的拼写；改名属于破坏性变更
 *    （菜单 seed / 角色授权 / 运行期缓存都会失配），要单独走快照 + 双 parity 评审。
 * 2. **只收真实执行点**：没有 controller 端点的权限串（死权限）不进本模块 ——
 *    `tooling/scripts` 的 `contract:permissions` 门禁（C12 从 server spec 迁入）会反向断言
 *    「每个 contract 值都被真实装饰器锚定」，死权限会在那里报红。seed 只做单侧包含
 *    （`sys_menu.permission ⊆ 全集`）。
 * 3. **不进本模块**：`app:demo:*` / `app:error:test`（仅服务端演练端点，无跨端消费）。
 *
 * 分组按路由域（`system:*` / `app:*` / `me:*`），次级按模块、再按动作；`Leaves<T>`
 * 把嵌套分组拍平成可枚举的联合类型，供前后端做 `satisfies` / 穷尽断言。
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
    PREFERENCE: {
      UPDATE_BASIC: 'system:user:preference:updateBasic',
      UPDATE_ACCESSIBILITY: 'system:user:preference:updateAccessibility',
      UPDATE_THEME: 'system:user:preference:updateTheme',
      UPDATE_LAYOUT: 'system:user:preference:updateLayout',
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
  },

  HEALTH: {
    NETWORK: 'app:health:network',
    POSTGRES: 'app:health:postgres',
    MEMORY_HEAP: 'app:health:memory-heap',
    MEMORY_RSS: 'app:health:memory-rss',
    DISK: 'app:health:disk',
  },
} as const

// ─── me:* ────────────────────────────────────────────────────────────────────

export const MePermissions = {
  AUTH: {
    OPAQUE: {
      CHANGE_PASSWORD: 'me:auth:opaque:changePassword',
    },
  },
} as const

/** `system:*` 权限码联合 */
export type SystemPermission = Leaves<typeof SystemPermissions>
/** `app:*` 权限码联合 */
export type AppPermission = Leaves<typeof AppPermissions>
/** `me:*` 权限码联合 */
export type MePermission = Leaves<typeof MePermissions>
/** 全量权限码联合（前后端共享的封闭值集） */
export type Permission = SystemPermission | AppPermission | MePermission
