// type-only：typeorm 是 CJS 包，本文件经 Node 原生类型剥离按 ESM 加载，具名值导入
// 无法静态解析（cjs-module-lexer 认不出 tslib 星转载出的名字）；类型导入剥离后零运行时依赖。
import type { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * v0.4.2 realm 旧库 → 最终全局模型前向收敛（v0.4.5）。
 * 仅 legacy realm 列存在时执行；最终库/新链 no-op，可重复执行，旧库单事务全有或全无。
 * 旧库记着被重写历史迁移的 ID，必须由本迁移直接归并数据、删 realm 对象、建全局索引。
 * 映射/合并/保留规则与 DOWN 不可逆边界：apps/docs/src/zh-CN/content/backend/postgresql.md。
 */

// SEED_OWNED_IDS_START
/** 当前 seed 拥有的内置菜单/角色 ID（各自全集；架构测试核对，防遗漏或漂移）。 */
export const SEED_OWNED_MENU_IDS = [
  '001b1262-ac50-5fbf-8bf0-cca2a87c8353',
  '004fc085-ff98-554f-bd05-ca770976760d',
  '00d7f530-efa0-5a3c-84a1-1876ea6ddf48',
  '027b926e-3619-50d7-a8d8-889ddf50c6c1',
  '030e0457-472c-5895-856d-b256aa4c60fc',
  '03440342-d08e-53cc-b3fe-67cd39573bcd',
  '04afa295-1a3f-507a-ad28-5a94142d251e',
  '08499b09-4bbb-5070-9d9a-4b16d273be51',
  '08780f42-4b2b-526d-b488-6a0237947c72',
  '0a07a50d-c271-5a17-bba9-d1700167d4d3',
  '0a34e9ef-3f5d-572a-9638-8d7679add12e',
  '0b7e3196-b6c8-5365-8311-9b6aa4d8b162',
  '0d13a021-bdb3-5519-bf73-9c234f500916',
  '0db539ed-d175-54d4-bd97-d6a665005953',
  '0fa5fb43-5d73-51ca-9c1b-ce52ff1258f4',
  '107468a9-7e10-5a85-ada6-49fa9cdd9317',
  '113bcb61-327a-5acd-ac5f-d1f1fb43d64e',
  '11f2084a-9e2e-5ca6-a8a5-93456cd98288',
  '12f12148-5334-540e-9c09-7adff743080e',
  '13778082-c7d2-5d03-8eb7-a82bc21aeb5d',
  '13a67fff-a205-5b3d-a4cb-83927f185ea4',
  '14a1484e-6eb0-5f78-986a-5d5da9ae7890',
  '157745f9-383c-540f-8d7f-f7c509b239f1',
  '1583c314-58f7-5d4d-baa3-7998cd7204e4',
  '185577be-b5c0-50fb-aa44-32a1eca73595',
  '19561e4e-f8e4-5292-a055-ca89a377fa5d',
  '1a29bfc5-47b7-5259-8870-9c00f5de1934',
  '1a9921b4-c228-5794-b87f-7a412bb300d4',
  '1cea26c3-1428-5184-9549-2bd2ae056c92',
  '1da2b40a-2d16-58ab-abdd-b83886a23ff1',
  '1dff6634-f5f2-5f92-9548-562c421b79a8',
  '20d98232-cc2e-559a-8232-441e9b75aa71',
  '21b48a33-c671-5de1-8e5a-b9a7f651dbc6',
  '2270b389-44a4-597f-996d-562882fbec56',
  '22c61bb4-969c-5d78-ac82-52184399bb5f',
  '242d2788-bf5d-5ccf-8000-5939e150ff7b',
  '24a8aa1c-13ec-5b0c-929a-ccad9cb667f5',
  '24c7d34b-021c-59a9-9dc5-d42a011daf23',
  '2530651a-73fb-5705-ba44-c910722da9cd',
  '2748aa73-db6f-454e-a527-b0fd7d6f70dc',
  '293dfd26-0467-5276-aa53-d49962e9d630',
  '2b2c8da8-d4b1-5402-8a6a-8690ced58756',
  '2d20b335-fba1-5d6b-85c7-bfacb2d6ed2c',
  '309a8526-66f4-5896-a09c-82d46414aeb8',
  '31f15344-16b6-5818-84a3-12fc4a075e84',
  '324de0f6-e709-5a9d-bfab-cfc5eba63346',
  '325c27e8-b347-555f-b02d-5182340f7dab',
  '33429187-39af-5e53-9290-eec0a81a8a2b',
  '342fcf94-fd7d-5e3c-b214-3e72b7406ccf',
  '346cb787-c87d-5e14-946e-909b192fa52c',
  '3496b49d-9e9c-506f-bae9-53ad2847e8bc',
  '34e0b258-7e8c-539c-aa2f-46563246a44c',
  '34f197b7-295d-5c57-91ec-7d5cfea146c7',
  '3996afa0-4b00-5e89-ba6c-ca8b88dde100',
  '3cf9e53a-3cb0-55bb-9ecd-6e82b9f5e6df',
  '3d020660-e7c1-5b72-b1cb-2e3985d4feff',
  '3d056856-022c-5792-b846-8aaaac893616',
  '40596d80-a530-5d3a-8ff5-197539011a1d',
  '43670245-c3d4-566b-858c-ff6570c42106',
  '446f369c-216f-5360-972c-85cc599af5ad',
  '44e19312-c572-5270-8a2b-a763cfd8ba56',
  '44fee04c-451b-57ed-994d-942864990061',
  '48085164-c2d9-499b-b92b-f93e9201a5ac',
  '484cde2f-6ad7-5437-82fd-2a154219d556',
  '491fbd4b-16ba-56a1-b46d-98b2bf8223a2',
  '4b5914ed-53e2-5450-abd3-7e94a86a755b',
  '4bfe42d9-f155-590b-ba3f-9b07968d869e',
  '4c502b2a-ecff-59cd-8b82-9b5b217b3afc',
  '4da44e44-580c-5e3e-90a4-5be29f70dac5',
  '51cde791-705a-5a15-a4fb-76379493c30e',
  '51e5472a-64ec-5f7a-b45e-1f67a16a989c',
  '55602772-70bc-594a-9b05-c54375aebc07',
  '57087d5a-c58a-5083-b275-b7deab125648',
  '5752a1b9-1b0c-557f-98ef-fcabb77cf143',
  '587540ff-a544-516d-8a05-5972fd1e2f3e',
  '5dd7bae6-2979-5a3d-a7a6-7107d340e7e3',
  '605e447f-1cdd-50bc-b017-2084672ec27d',
  '62a42e3b-292a-5ace-891d-d4f7c75d88a9',
  '6327a4ba-8c72-55ba-a6b0-7432adcda42b',
  '64c63870-68e4-57b3-b12c-cb816a97ad19',
  '692a6131-da71-5bec-972a-fc93139ee61e',
  '6ad421d3-aea9-576c-9d4d-6d0d08391103',
  '6b1fac74-cf64-5062-a285-cd90b9662573',
  '6cdea5ab-b03a-58ee-ab99-7c6e30405aa7',
  '71b9cf53-152d-5d2a-941a-cb67b55223bc',
  '753f368c-eb96-5d3a-913b-227dec2539c5',
  '75471049-cb52-5c68-a50e-dc72ace8d6c6',
  '769a2cfc-2ff8-543b-80c1-0633613b3f18',
  '786bd59b-4068-590d-b189-fe5fde4e389d',
  '797c4e15-4301-5684-b941-e8192f723a9c',
  '7cf8cb8e-40f5-57f9-b157-a6677b17a57b',
  '7e064362-79ea-50dd-a76e-22a70d58e65b',
  '807cc2e9-51fa-53a6-91e5-94e92eb3e1b2',
  '80cb4020-3166-56a8-9c42-0edc066cf8c5',
  '819fe703-9c6b-5e28-a075-65520db526a9',
  '83075443-5314-5039-b786-fa1a08803c01',
  '85be61e1-0726-5c2c-822a-497ef0dd45b1',
  '8615fefa-5cca-5835-bf4b-7464d54ef334',
  '8954c015-f4a3-51da-adcc-10cd343c9747',
  '89b40e08-a0e2-518b-b025-2c5b51416433',
  '8a2adb8f-0c35-55b8-9e83-a53552f48703',
  '8aab17c3-6b6e-5480-845f-2fcc489ab2d5',
  '8f0c2a10-6b1d-4a3e-9c7f-3a0d9e5b1c01',
  '8f0c2a10-6b1d-4a3e-9c7f-3a0d9e5b1c02',
  '8f0c2a10-6b1d-4a3e-9c7f-3a0d9e5b1c03',
  '8f0c2a10-6b1d-4a3e-9c7f-3a0d9e5b1c04',
  '92f861f1-c050-5e31-bdac-3f0354286e0b',
  '93aeee41-0885-5678-bdee-1cc48a62d629',
  '9403f8bc-cf41-5a25-afaa-0632b4a928fb',
  '979688f6-662a-5f55-ae36-0f66420c28c3',
  '994e18bb-1c35-5406-9e94-5b0fff7c7fcf',
  '99796cce-0d42-559d-ab90-6b31507847bb',
  '9d25d7c8-609c-5ef1-ad01-b83e3c3f1ae1',
  'a019903e-60cc-5fc9-983a-8af8cce380c4',
  'a0ef083a-3b69-5890-bd22-98a2bcb2d427',
  'a1931194-3c5a-57ed-8a68-55982c26f707',
  'a4ffc90c-0c11-5fe8-b0ba-3c2fa23d5eba',
  'a5540f34-902b-50b3-8629-9ca72c37b4e5',
  'a9d4bc94-f5ff-589d-8c2c-c390097d74bc',
  'aa0eed38-29ea-5d6b-8de8-e35d053d5d67',
  'aa302fbd-46ef-5f9f-9b1b-053660e83819',
  'aa4e0f34-783a-5dfd-b693-bf6fedae1203',
  'aa52b585-f261-5cb1-b3a3-b522f0ba314e',
  'abf072c9-fe49-5c32-8e3c-b462a04f2027',
  'ac3b9735-ce9e-51df-8b4d-0d730af2b55b',
  'ae978332-5e41-5d14-89cf-c4d901939c8a',
  'afd9ded0-55af-53b4-9f77-af8fe76b15ab',
  'b3c648d8-62ee-5172-b4ec-a60777d8752d',
  'b47a32ad-094b-5f14-a283-26a6e029c6bf',
  'b5d612e0-2748-56ee-9d6a-c49914d18efc',
  'b625be55-5b44-58b0-9453-98bdd9459913',
  'b651bd75-5911-5440-9e89-d2db24b585ef',
  'b72b706a-b190-5b23-b351-15717a0d101f',
  'b8fd92f6-b087-51d0-8aa5-a5da9383396b',
  'ba67d460-7e5a-5a25-a231-51a05aee32d1',
  'bb2ddd64-8e8c-5024-a253-6e3ddadb4117',
  'bdbb52bf-99f1-590b-b35d-00619606f924',
  'be68cf25-7e34-51b2-98e2-9c74fb04983e',
  'bfa3c226-5a62-5f51-9669-d48245678bd8',
  'c043a049-16ef-50f4-930e-2e7286731627',
  'c2507816-3388-5121-8621-82b208c2bb68',
  'c4bc4603-e26a-5c39-aeac-7833cac5df6b',
  'c9fea186-c7e9-58db-9e6b-1f1354e007e7',
  'cec750dc-2c6e-54f4-81c4-a3eed3b48b14',
  'd02028b4-4784-5ac0-9eb2-2935de109244',
  'd0fa4027-bdc5-536a-8197-bc8f19ab7bda',
  'd1529b14-d2a2-5453-9ba3-a500e4494f95',
  'd193934c-128a-51b8-8122-444df4059004',
  'd20c81eb-1e47-503a-b281-44359fc8460a',
  'd3098dc1-7da1-5c9e-8fb1-65a7408fb79a',
  'd539e2e2-b505-56ba-9a48-92c90e530dce',
  'd54ee745-31b7-5897-987a-6efa7249e1e3',
  'd8d1caf7-e8b7-5840-829b-f7f0feb805d6',
  'd8e9104b-df89-54e1-b865-483e1a14e04e',
  'd93b3e86-3998-5c35-8d67-60a3baf7d3c8',
  'd9bd08d8-d469-5f84-b320-f9e5c13aadef',
  'dad3a828-b70d-5bb1-9ce5-26052afdd242',
  'dcdaa72d-5236-552a-bd58-4b2d395f0dad',
  'dd765195-4e5b-5dc1-a2dc-bdee352d2489',
  'de0dabe4-90d2-5325-8d83-c766290aa565',
  'dead5f91-a943-566a-8997-5b66709ffa2c',
  'dffb8b49-7965-59de-aba5-f6e52932f31c',
  'e2c4f0a1-8d3b-5b2e-9f41-6a7c5d0b8e21',
  'e3858a70-44d1-58f1-a0db-f50b22e9fe28',
  'e4f3f46e-4e84-5b2b-bfc7-5318b07bd553',
  'e55146e5-cd6b-50cd-932a-ee4d06162dc7',
  'ea18b07b-95d7-54f2-8b12-4472228c7f03',
  'eb26136d-066f-5221-890e-a971c6dc02c9',
  'ed21247d-54a4-5d87-a4d6-def728bb7ab6',
  'f23a87d5-2de5-5f38-ba64-1eb84097dffc',
  'f23f67ab-5c77-50ca-bdf3-6b32f51d5ec1',
  'f3579862-8738-5449-95fc-3fd33eaf2f74',
  'f49cdd44-ccaf-5f68-8916-1af9e48715d2',
  'f749edde-53e9-5ebc-ae5a-7700b0ddf86f',
  'f8aadce4-c789-5be0-a783-9c13972f5dbc',
  'f97ba5d2-f04d-5eed-a65c-77b35db38f6c',
  'fa0e27bb-e3b3-5071-a621-fa796ab7094f',
  'faa3e019-ffe5-5c09-b007-c98917e3c011',
  'fb0d0fa9-7b2a-5421-8af8-520e68289691',
  'fcc3071c-668a-5f67-a7cc-9436b85edca8',
  'fededec7-88dd-51fb-b60e-8a5bde12c33c',
  '8f0c2a10-6b1d-4a3e-9c7f-3a0d9e5b1e01',
  '8f0c2a10-6b1d-4a3e-9c7f-3a0d9e5b1e02',
  '8f0c2a10-6b1d-4a3e-9c7f-3a0d9e5b1e03',
  '8f0c2a10-6b1d-4a3e-9c7f-3a0d9e5b1e04',
  '8f0c2a10-6b1d-4a3e-9c7f-3a0d9e5b1e05',
  '8f0c2a10-6b1d-4a3e-9c7f-3a0d9e5b1d01',
  '753eceee-ff20-41e5-a318-5b58a6683d81',
] as const

export const SEED_OWNED_ROLE_IDS = [
  '09240451-323b-5349-9d58-7635f638a24d',
  '15613ce7-f470-5994-9a6f-65b5491b62c7',
  '3055c85c-8f55-53c9-8c7a-366fef0a8183',
  '623fc890-79aa-59fd-8d26-239291b5049d',
  'd6e8ca57-1faf-56d7-b090-9ff0c0b78ce6',
  'eeb5619e-48ef-52a9-860a-c3d90dc5b97c',
  '929c8e52-b0f6-5971-ad1b-39b3ff548d50',
] as const
// SEED_OWNED_IDS_END

const CLEANUP_TEMP_SQL = [
  `DROP TABLE IF EXISTS pg_temp.legacy_seed_menu_ids`,
  `DROP TABLE IF EXISTS pg_temp.legacy_seed_role_ids`,
  `DROP TABLE IF EXISTS pg_temp.legacy_menu_map`,
  `DROP TABLE IF EXISTS pg_temp.legacy_menu_name_merge`,
  `DROP TABLE IF EXISTS pg_temp.legacy_menu_perm_merge`,
  `DROP TABLE IF EXISTS pg_temp.legacy_policy_eligible`,
  `DROP TABLE IF EXISTS pg_temp.legacy_policy_winner`,
  `DROP TABLE IF EXISTS pg_temp.legacy_role_name_merge`,
]

const ROLE_FLAG_SQL = [
  `ALTER TABLE sys_role ADD COLUMN IF NOT EXISTS is_super boolean NOT NULL DEFAULT false`,
  `ALTER TABLE sys_role ADD COLUMN IF NOT EXISTS is_read_only boolean NOT NULL DEFAULT false`,
  `ALTER TABLE sys_role ADD COLUMN IF NOT EXISTS require_mfa boolean NOT NULL DEFAULT true`,
  `ALTER TABLE sys_role ADD COLUMN IF NOT EXISTS is_protected boolean NOT NULL DEFAULT false`,
]

/** 当前 seed 拥有的内置菜单/角色 ID：任何唯一键冲突都让 seed 权威行获胜，seed 重放才能收敛。 */
const SEED_AUTHORITY_SQL = [
  `CREATE TEMP TABLE legacy_seed_menu_ids (id uuid PRIMARY KEY)`,
  `INSERT INTO legacy_seed_menu_ids (id) VALUES ${SEED_OWNED_MENU_IDS.map((id) => `('${id}'::uuid)`).join(', ')}`,
  `CREATE TEMP TABLE legacy_seed_role_ids (id uuid PRIMARY KEY)`,
  `INSERT INTO legacy_seed_role_ids (id) VALUES ${SEED_OWNED_ROLE_IDS.map((id) => `('${id}'::uuid)`).join(', ')}`,
]

/**
 * v0.4.2 seed 在 app realm 下多出的 6 条行（最终 seed 已删除）；每条的全局标准行都在旧库
 * admin realm 下已存在（v0.4.2/v0.4.4 seed 的稳定 ID）。只映射这 6 条，不按名称猜业务菜单。
 */
const BUILTIN_MENU_MAP_SQL = [
  `CREATE TEMP TABLE legacy_menu_map (
     legacy_id uuid PRIMARY KEY,
     canonical_id uuid NOT NULL
   )`,
  `INSERT INTO legacy_menu_map (legacy_id, canonical_id) VALUES
     ('7eb3a251-7d53-5400-bf63-c47c1da30a4f', '185577be-b5c0-50fb-aa44-32a1eca73595'),
     ('21afa202-25d1-4c36-99c8-f3c57cc375ae', '51e5472a-64ec-5f7a-b45e-1f67a16a989c'),
     ('25ec309a-fd2a-440a-85db-2695dc644f34', '605e447f-1cdd-50bc-b017-2084672ec27d'),
     ('a03ce6b3-bb0b-4094-8e62-2087ade8f762', 'a4ffc90c-0c11-5fe8-b0ba-3c2fa23d5eba'),
     ('80573cb5-59a4-4b2c-a943-1315760aeae8', '8aab17c3-6b6e-5480-845f-2fcc489ab2d5'),
     ('a5d737fa-0c22-4761-8759-5516dd9d9cb0', '753eceee-ff20-41e5-a318-5b58a6683d81')`,
  `DO $$
   DECLARE broken record;
   BEGIN
     SELECT m.legacy_id, m.canonical_id
       INTO broken
       FROM legacy_menu_map m
      WHERE EXISTS (SELECT 1 FROM sys_menu s WHERE s.id = m.legacy_id)
        AND NOT EXISTS (SELECT 1 FROM sys_menu s WHERE s.id = m.canonical_id)
      LIMIT 1;
     IF broken IS NOT NULL THEN
       RAISE EXCEPTION
         'legacy menu % exists but its canonical row % is missing; refuse to delete or remap',
         broken.legacy_id, broken.canonical_id;
     END IF;
   END $$`,
  // 旧 app Shared 根下的自定义子节点改挂标准 admin 根；6 条待淘汰行本身不参与改挂。
  `UPDATE sys_menu AS child
      SET pid = m.canonical_id
     FROM legacy_menu_map AS m
    WHERE child.pid = m.legacy_id
      AND NOT EXISTS (
        SELECT 1 FROM legacy_menu_map AS child_map WHERE child_map.legacy_id = child.id
      )`,
  // 先把旧行上的角色引用补到标准行（已有则跳过），后续删除旧行不丢任何有效权限。
  `INSERT INTO sys_role_menu (role_id, menu_id)
   SELECT rm.role_id, m.canonical_id
     FROM sys_role_menu AS rm
     JOIN legacy_menu_map AS m ON m.legacy_id = rm.menu_id
    WHERE EXISTS (SELECT 1 FROM sys_menu AS s WHERE s.id = m.legacy_id)
      AND EXISTS (SELECT 1 FROM sys_menu AS s WHERE s.id = m.canonical_id)
   ON CONFLICT DO NOTHING`,
  `DELETE FROM sys_role_menu AS rm
    USING legacy_menu_map AS m
    WHERE rm.menu_id = m.legacy_id`,
  // 子节点全部删除/改挂后再删旧 Shared 根；先删其余 5 条，避免自引用 FK RESTRICT。
  `DELETE FROM sys_menu AS s
    USING legacy_menu_map AS m
    WHERE s.id = m.legacy_id
      AND s.id <> '21afa202-25d1-4c36-99c8-f3c57cc375ae'`,
  `DELETE FROM sys_menu AS s
    USING legacy_menu_map AS m
    WHERE s.id = m.legacy_id`,
]

const GENERIC_MENU_NAME_SQL = [
  `CREATE TEMP TABLE legacy_menu_name_merge AS
   WITH ranked AS (
     SELECT m.id,
            row_number() OVER (
              PARTITION BY m.name
              ORDER BY (seed.id IS NOT NULL) DESC, (m.realm = 'admin') DESC, m.created_at, m.id
            ) AS rn,
            first_value(m.id) OVER (
              PARTITION BY m.name
              ORDER BY (seed.id IS NOT NULL) DESC, (m.realm = 'admin') DESC, m.created_at, m.id
            ) AS winner_id
       FROM sys_menu AS m
       LEFT JOIN legacy_seed_menu_ids AS seed ON seed.id = m.id
      WHERE m.name IS NOT NULL
   )
   SELECT id AS loser_id, winner_id
     FROM ranked
    WHERE rn > 1`,
  // 名称是 Vue Router name / keep-alive 键，必须全局唯一；追加完整 UUID 保证确定性且不撞名。
  `UPDATE sys_menu AS m
      SET name = m.name || ' [legacy ' || m.id::text || ']'
     FROM legacy_menu_name_merge AS d
    WHERE m.id = d.loser_id`,
]

const GENERIC_MENU_PERMISSION_SQL = [
  `CREATE TEMP TABLE legacy_menu_perm_merge AS
   WITH ranked AS (
     SELECT m.id,
            row_number() OVER (
              PARTITION BY m.permission
              ORDER BY
                (seed.id IS NOT NULL) DESC,
                m.status DESC,
                (m.realm = 'admin') DESC,
                m.created_at,
                m.id
            ) AS rn,
            first_value(m.id) OVER (
              PARTITION BY m.permission
              ORDER BY
                (seed.id IS NOT NULL) DESC,
                m.status DESC,
                (m.realm = 'admin') DESC,
                m.created_at,
                m.id
            ) AS winner_id
       FROM sys_menu AS m
       LEFT JOIN legacy_seed_menu_ids AS seed ON seed.id = m.id
      WHERE m.permission IS NOT NULL
   )
   SELECT id AS loser_id, winner_id
     FROM ranked
    WHERE rn > 1`,
  // 胜者非 element（可承载子节点）时，loser 的直接子节点改挂 winner；子节点自身 role_menu 不复制，
  // 只有 loser 的授权引用迁到同权限 winner，所以不扩大任何角色的权限，也不把子节点权限扩散出去。
  // 胜者是 element 时不能合法承载子树：不改挂（保持子节点原归属，loser 停用后需人工复核此异常形态）。
  `UPDATE sys_menu AS child
      SET pid = d.winner_id
     FROM legacy_menu_perm_merge AS d
    WHERE child.pid = d.loser_id
      AND child.id <> d.winner_id
      AND EXISTS (
        SELECT 1 FROM sys_menu AS winner
         WHERE winner.id = d.winner_id AND winner.type <> 'element'
      )`,
  `INSERT INTO sys_role_menu (role_id, menu_id)
   SELECT rm.role_id, d.winner_id
     FROM sys_role_menu AS rm
     JOIN legacy_menu_perm_merge AS d ON d.loser_id = rm.menu_id
   ON CONFLICT DO NOTHING`,
  `DELETE FROM sys_role_menu AS rm
    USING legacy_menu_perm_merge AS d
    WHERE rm.menu_id = d.loser_id`,
  // 行保留用于审计/历史菜单树，但清空重复权限并停用、隐藏，避免全局唯一索引冲突与双份授权。
  `UPDATE sys_menu AS m
      SET permission = NULL,
          status = false,
          is_show = false
     FROM legacy_menu_perm_merge AS d
    WHERE m.id = d.loser_id`,
]

const POLICY_MERGE_SQL = [
  // 同 client_type 至少一行启用时，逐列配置只能来自启用行；全组停用时才允许回退到停用行配置。
  `CREATE TEMP TABLE legacy_policy_eligible AS
   SELECT x.*
     FROM auth_client_policy AS x
    WHERE x.status = true
       OR NOT EXISTS (
         SELECT 1
           FROM auth_client_policy AS active
          WHERE active.client_type = x.client_type AND active.status = true
       )`,
  `CREATE TEMP TABLE legacy_policy_winner AS
   WITH scored AS (
     SELECT id,
            client_type,
            status,
            updated_at,
            (
              (allow_concurrent IS NOT NULL)::int +
              (share_token IS NOT NULL)::int +
              (max_sessions IS NOT NULL)::int +
              (on_new_login IS NOT NULL)::int +
              (replace_scope IS NOT NULL)::int +
              (absolute_ttl_seconds IS NOT NULL)::int +
              (require_device IS NOT NULL)::int +
              (require_sign IS NOT NULL)::int +
              (require_cap IS NOT NULL)::int +
              (require_mfa IS NOT NULL)::int +
              (allowed_login_channels IS NOT NULL)::int +
              (require_mfa_setup IS NOT NULL)::int
            ) AS configured_fields
       FROM auth_client_policy
   ),
   ranked AS (
     SELECT id,
            client_type,
            row_number() OVER (
              PARTITION BY client_type
              ORDER BY status DESC, configured_fields DESC, updated_at DESC, id DESC
            ) AS rn
       FROM scored
   )
   SELECT client_type, id AS winner_id
     FROM ranked
    WHERE rn = 1`,
  // 每个配置列从 legacy_policy_eligible 取“最近更新的非 NULL 值”：启用组内停用行的显式值
  // 不得渗入启用策略；只有全组停用时 eligible 才包含停用行，用于保留纯停用策略的配置。
  `UPDATE auth_client_policy AS p
      SET allow_concurrent = (
            SELECT x.allow_concurrent FROM legacy_policy_eligible AS x
             WHERE x.client_type = p.client_type AND x.allow_concurrent IS NOT NULL
             ORDER BY x.updated_at DESC, x.id DESC LIMIT 1),
          share_token = (
            SELECT x.share_token FROM legacy_policy_eligible AS x
             WHERE x.client_type = p.client_type AND x.share_token IS NOT NULL
             ORDER BY x.updated_at DESC, x.id DESC LIMIT 1),
          max_sessions = (
            SELECT x.max_sessions FROM legacy_policy_eligible AS x
             WHERE x.client_type = p.client_type AND x.max_sessions IS NOT NULL
             ORDER BY x.updated_at DESC, x.id DESC LIMIT 1),
          on_new_login = (
            SELECT x.on_new_login FROM legacy_policy_eligible AS x
             WHERE x.client_type = p.client_type AND x.on_new_login IS NOT NULL
             ORDER BY x.updated_at DESC, x.id DESC LIMIT 1),
          replace_scope = (
            SELECT x.replace_scope FROM legacy_policy_eligible AS x
             WHERE x.client_type = p.client_type AND x.replace_scope IS NOT NULL
             ORDER BY x.updated_at DESC, x.id DESC LIMIT 1),
          absolute_ttl_seconds = (
            SELECT x.absolute_ttl_seconds FROM legacy_policy_eligible AS x
             WHERE x.client_type = p.client_type AND x.absolute_ttl_seconds IS NOT NULL
             ORDER BY x.updated_at DESC, x.id DESC LIMIT 1),
          require_device = (
            SELECT x.require_device FROM legacy_policy_eligible AS x
             WHERE x.client_type = p.client_type AND x.require_device IS NOT NULL
             ORDER BY x.updated_at DESC, x.id DESC LIMIT 1),
          require_sign = (
            SELECT x.require_sign FROM legacy_policy_eligible AS x
             WHERE x.client_type = p.client_type AND x.require_sign IS NOT NULL
             ORDER BY x.updated_at DESC, x.id DESC LIMIT 1),
          require_cap = (
            SELECT x.require_cap FROM legacy_policy_eligible AS x
             WHERE x.client_type = p.client_type AND x.require_cap IS NOT NULL
             ORDER BY x.updated_at DESC, x.id DESC LIMIT 1),
          require_mfa = (
            SELECT x.require_mfa FROM legacy_policy_eligible AS x
             WHERE x.client_type = p.client_type AND x.require_mfa IS NOT NULL
             ORDER BY x.updated_at DESC, x.id DESC LIMIT 1),
          allowed_login_channels = (
            SELECT x.allowed_login_channels FROM legacy_policy_eligible AS x
             WHERE x.client_type = p.client_type AND x.allowed_login_channels IS NOT NULL
             ORDER BY x.updated_at DESC, x.id DESC LIMIT 1),
          require_mfa_setup = (
            SELECT x.require_mfa_setup FROM legacy_policy_eligible AS x
             WHERE x.client_type = p.client_type AND x.require_mfa_setup IS NOT NULL
             ORDER BY x.updated_at DESC, x.id DESC LIMIT 1),
          status = (
            SELECT bool_or(x.status) FROM auth_client_policy AS x
             WHERE x.client_type = p.client_type),
          version = (
            SELECT max(x.version) FROM auth_client_policy AS x
             WHERE x.client_type = p.client_type),
          updated_at = (
            SELECT max(x.updated_at) FROM auth_client_policy AS x
             WHERE x.client_type = p.client_type)
     FROM legacy_policy_winner AS w
    WHERE p.id = w.winner_id`,
  `DELETE FROM auth_client_policy AS p
    USING legacy_policy_winner AS w
    WHERE p.client_type = w.client_type
      AND p.id <> w.winner_id`,
]

const ROLE_MERGE_AND_FLAGS_SQL = [
  `CREATE TEMP TABLE legacy_role_name_merge AS
   WITH ranked AS (
     SELECT r.id,
            row_number() OVER (
              PARTITION BY r.role_name
              ORDER BY (seed.id IS NOT NULL) DESC, (r.realm = 'admin') DESC, r.created_at, r.id
            ) AS rn
       FROM sys_role AS r
       LEFT JOIN legacy_seed_role_ids AS seed ON seed.id = r.id
      WHERE r.role_name IS NOT NULL
   )
   SELECT id AS loser_id
     FROM ranked
    WHERE rn > 1`,
  `UPDATE sys_role AS r
      SET role_name = r.role_name || ' [legacy ' || r.id::text || ']'
     FROM legacy_role_name_merge AS d
    WHERE r.id = d.loser_id`,
  // 仅 legacy 路径回填内置角色；角色 ID 是 v0.4.2 seed 稳定 ID，避免按角色名误伤自定义同名角色。
  `UPDATE sys_role AS r
      SET is_super = v.is_super,
          is_read_only = v.is_read_only,
          require_mfa = v.require_mfa,
          is_protected = v.is_protected
     FROM (VALUES
       ('3055c85c-8f55-53c9-8c7a-366fef0a8183'::uuid, true,  false, true,  true),
       ('eeb5619e-48ef-52a9-860a-c3d90dc5b97c'::uuid, false, false, true,  true),
       ('09240451-323b-5349-9d58-7635f638a24d'::uuid, false, false, true,  false),
       ('d6e8ca57-1faf-56d7-b090-9ff0c0b78ce6'::uuid, false, true,  true,  false),
       ('929c8e52-b0f6-5971-ad1b-39b3ff548d50'::uuid, false, false, false, false),
       ('15613ce7-f470-5994-9a6f-65b5491b62c7'::uuid, false, false, true,  false),
       ('623fc890-79aa-59fd-8d26-239291b5049d'::uuid, false, false, true,  false)
     ) AS v(id, is_super, is_read_only, require_mfa, is_protected)
    WHERE r.id = v.id`,
]

const DROP_REALM_SQL = [
  `DROP INDEX IF EXISTS uq_menu_realm_name`,
  `DROP INDEX IF EXISTS idx_sys_menu_realm`,
  `DROP INDEX IF EXISTS uq_sys_role_realm_name`,
  `DROP INDEX IF EXISTS idx_sys_role_realm`,
  `DROP INDEX IF EXISTS idx_sys_user_realm`,
  `DROP INDEX IF EXISTS uq_client_policy_realm_client_type`,

  `ALTER TABLE sys_menu DROP CONSTRAINT IF EXISTS ck_sys_menu_realm`,
  `ALTER TABLE sys_menu DROP COLUMN IF EXISTS realm`,
  `ALTER TABLE sys_role DROP CONSTRAINT IF EXISTS ck_sys_role_realm`,
  `ALTER TABLE sys_role DROP COLUMN IF EXISTS realm`,
  `ALTER TABLE sys_user DROP CONSTRAINT IF EXISTS ck_sys_user_realm`,
  `ALTER TABLE sys_user DROP COLUMN IF EXISTS realm`,
  `ALTER TABLE sys_log_auth DROP CONSTRAINT IF EXISTS ck_log_auth_realm`,
  `ALTER TABLE sys_log_auth DROP COLUMN IF EXISTS realm`,
  `ALTER TABLE auth_refresh_token DROP CONSTRAINT IF EXISTS ck_rt_realm`,
  `ALTER TABLE auth_refresh_token DROP COLUMN IF EXISTS realm`,
  `ALTER TABLE auth_client_policy DROP CONSTRAINT IF EXISTS ck_client_policy_realm`,
  `ALTER TABLE auth_client_policy DROP COLUMN IF EXISTS realm`,
]

const FINAL_INDEX_SQL = [
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_role_name ON sys_role (role_name)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_menu_name ON sys_menu (name) WHERE "name" IS NOT NULL`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_menu_permission
     ON sys_menu (permission) WHERE "permission" IS NOT NULL`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_client_policy_client_type
     ON auth_client_policy (client_type)`,
]

const LEGACY_REALM_TABLES = [
  'sys_user',
  'sys_role',
  'sys_menu',
  'sys_log_auth',
  'auth_refresh_token',
  'auth_client_policy',
] as const

const LEGACY_REALM_SQL = `
  SELECT COALESCE(json_agg(table_name::text ORDER BY table_name), '[]'::json) AS present
    FROM information_schema.columns
   WHERE table_schema = 'public'
     AND column_name = 'realm'
     AND table_name IN (
       'sys_user',
       'sys_role',
       'sys_menu',
       'sys_log_auth',
       'auth_refresh_token',
       'auth_client_policy'
     )
`

function incompleteLegacyMessage(present: readonly string[]): string {
  const missing = LEGACY_REALM_TABLES.filter((table) => !present.includes(table))
  return (
    `incomplete legacy realm schema: realm columns present on [${present.join(', ')}], ` +
    `missing on [${missing.join(', ')}]. v0.4.5 requires all six v0.4.2 realm columns for atomic ` +
    'convergence; restore the full v0.4.2 backup or repair the schema before retrying.'
  )
}

export class ConvergeLegacyRealm2026122800000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    const [state] = (await queryRunner.query(LEGACY_REALM_SQL)) as Array<{ present: string[] }>
    const present = state?.present ?? []
    if (present.length === 0) {
      // 最终 schema / 全新链：#37 已按原语义完成，这里是纯 no-op。
      return
    }
    if (present.length !== LEGACY_REALM_TABLES.length) {
      throw new Error(`[ConvergeLegacyRealm] ${incompleteLegacyMessage(present)}`)
    }

    const stages = [
      CLEANUP_TEMP_SQL,
      ROLE_FLAG_SQL,
      SEED_AUTHORITY_SQL,
      BUILTIN_MENU_MAP_SQL,
      GENERIC_MENU_NAME_SQL,
      GENERIC_MENU_PERMISSION_SQL,
      POLICY_MERGE_SQL,
      ROLE_MERGE_AND_FLAGS_SQL,
      DROP_REALM_SQL,
      FINAL_INDEX_SQL,
      CLEANUP_TEMP_SQL,
    ]
    for (const sqls of stages) {
      for (const sql of sqls) {
        await queryRunner.query(sql)
      }
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    const [state] = (await queryRunner.query(
      `SELECT EXISTS (
         SELECT 1 FROM public.migrations WHERE "timestamp" = $1
       ) AS legacy`,
      [1793550000000],
    )) as Array<{ legacy: boolean }>

    if (state?.legacy === true) {
      // 旧链 179355（AuthClientPolicyRealm）仍在迁移账本 = 这是一次真实 legacy 收敛，不能回退。
      throw new Error(
        '[ConvergeLegacyRealm] irreversible on v0.4.2 legacy databases: migration:revert would remove ' +
          'this ledger entry, and a second revert would run #37 down and drop role security columns/indexes ' +
          'from converged data. Restore the pre-v0.4.5 database backup instead; no automatic rollback exists.',
      )
    }

    // 全新最终链 / 已处于最终 schema 的库：#38 up 是 no-op，只移除此 no-op 账本记录是安全的，
    // #37 的 down 仍可正常回退其自有列/索引（集成测试 globalSetup 的 up → down → up 依赖此路径）。
  }
}
