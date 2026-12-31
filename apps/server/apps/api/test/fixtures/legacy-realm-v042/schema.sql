--
-- PostgreSQL database dump
--


-- Dumped from database version 19.0
-- Dumped by pg_dump version 19.0

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET transaction_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

--
-- Name: app; Type: SCHEMA; Schema: -; Owner: -
--

CREATE SCHEMA app;


--
-- Name: pg_trgm; Type: EXTENSION; Schema: -; Owner: -
--

CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public;


--
-- Name: EXTENSION pg_trgm; Type: COMMENT; Schema: -; Owner: -
--

COMMENT ON EXTENSION pg_trgm IS 'text similarity measurement and index searching based on trigrams';


--
-- Name: data_scope_allow_all(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.data_scope_allow_all() RETURNS boolean
    LANGUAGE sql STABLE
    AS $$
      SELECT app.data_scope_mode() IN ('all', 'system')
    $$;


--
-- Name: data_scope_dept_ids(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.data_scope_dept_ids() RETURNS uuid[]
    LANGUAGE sql STABLE
    AS $$
      SELECT CASE
        WHEN current_setting('app.data_scope.dept_ids', true) IS NULL
          OR current_setting('app.data_scope.dept_ids', true) = '' THEN '{}'::uuid[]
        ELSE string_to_array(current_setting('app.data_scope.dept_ids', true), ',')::uuid[]
      END
    $$;


--
-- Name: data_scope_mode(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.data_scope_mode() RETURNS text
    LANGUAGE sql STABLE
    AS $$
      SELECT COALESCE(NULLIF(current_setting('app.data_scope.mode', true), ''), 'anonymous')
    $$;


--
-- Name: data_scope_user_dept_id(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.data_scope_user_dept_id() RETURNS uuid
    LANGUAGE sql STABLE
    AS $$
      SELECT NULLIF(current_setting('app.data_scope.user_dept_id', true), '')::uuid
    $$;


--
-- Name: data_scope_user_id(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.data_scope_user_id() RETURNS uuid
    LANGUAGE sql STABLE
    AS $$
      SELECT NULLIF(current_setting('app.data_scope.user_id', true), '')::uuid
    $$;


SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: app_demo; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.app_demo (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    demo_string text,
    demo_phone_number text,
    demo_string_array text[] NOT NULL,
    demo_number integer,
    demo_number_array integer[] NOT NULL,
    demo_boolean boolean DEFAULT false NOT NULL,
    demo_boolean_array boolean[] NOT NULL,
    demo_date timestamp with time zone,
    demo_date_array timestamp with time zone[] NOT NULL,
    demo_enum smallint DEFAULT 1 NOT NULL,
    demo_enum_array smallint[] NOT NULL,
    demo_uuid uuid,
    demo_uuid_array uuid[] NOT NULL,
    demo_object jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    created_by uuid,
    dept_id uuid,
    CONSTRAINT ck_app_demo_enum CHECK ((demo_enum = ANY (ARRAY[1, 2, 3, 4])))
);

ALTER TABLE ONLY public.app_demo FORCE ROW LEVEL SECURITY;


--
-- Name: COLUMN app_demo.created_by; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.app_demo.created_by IS '创建者（数据权限 owner 列；松引用 sys_user.id，不建 FK）';


--
-- Name: COLUMN app_demo.dept_id; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.app_demo.dept_id IS '所属部门（数据权限部门系档位的行级归属；create 回填创建者 sys_employee.dept_id，无职工行为 NULL = 仅 ALL 可见）';


--
-- Name: app_error; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.app_error (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    message text,
    stack text,
    status_code integer,
    path text,
    method character varying(8),
    headers jsonb DEFAULT '{}'::jsonb NOT NULL,
    payload jsonb,
    raw_payload text,
    error_type text,
    user_id uuid,
    response_code character varying(16),
    response_msg text,
    ip text,
    env character varying(16),
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ck_app_error_env CHECK (((env)::text = ANY ((ARRAY['development'::character varying, 'stage'::character varying, 'production'::character varying])::text[]))),
    CONSTRAINT ck_app_error_method CHECK (((method)::text = ANY ((ARRAY['GET'::character varying, 'POST'::character varying, 'PUT'::character varying, 'PATCH'::character varying, 'DELETE'::character varying, 'OPTIONS'::character varying, 'HEAD'::character varying])::text[])))
);


--
-- Name: app_key; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.app_key (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    key text NOT NULL,
    type character varying(16) NOT NULL,
    version integer NOT NULL,
    status character varying(16) DEFAULT 'ACTIVE'::character varying NOT NULL,
    valid_start timestamp with time zone NOT NULL,
    valid_end timestamp with time zone,
    rotate_after timestamp with time zone,
    meta jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ck_app_key_status CHECK (((status)::text = ANY ((ARRAY['ACTIVE'::character varying, 'DEPRECATED'::character varying, 'DISABLED'::character varying])::text[]))),
    CONSTRAINT ck_app_key_type CHECK (((type)::text = ANY ((ARRAY['RSA_PAIR'::character varying, 'AES_KEY_URL'::character varying, 'JWT_AT'::character varying, 'JWT_RT'::character varying])::text[])))
);


--
-- Name: app_monitor_user; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.app_monitor_user (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    visitor_id text,
    user_id uuid,
    device_id text,
    auth boolean DEFAULT false NOT NULL,
    focus boolean DEFAULT false NOT NULL,
    is_left boolean DEFAULT false NOT NULL,
    current_router text,
    first_visit_at timestamp with time zone DEFAULT now() NOT NULL,
    last_active_at timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE ONLY public.app_monitor_user FORCE ROW LEVEL SECURITY;


--
-- Name: app_setting; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.app_setting (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    setting_name text NOT NULL,
    setting_key text NOT NULL,
    setting_value text NOT NULL,
    setting_type character varying(16) NOT NULL,
    remark text,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ck_app_setting_type CHECK (((setting_type)::text = ANY ((ARRAY['auth'::character varying, 'global'::character varying, 'functional'::character varying])::text[])))
);


--
-- Name: auth_client_policy; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.auth_client_policy (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    client_type character varying(24) NOT NULL,
    allow_concurrent boolean DEFAULT true,
    share_token boolean DEFAULT false,
    max_sessions integer DEFAULT 5,
    on_new_login character varying(16) DEFAULT 'reject'::character varying,
    replace_scope character varying(16) DEFAULT 'same_client'::character varying,
    absolute_ttl_seconds integer,
    require_device boolean DEFAULT true,
    require_sign boolean DEFAULT true,
    require_cap boolean DEFAULT true,
    require_mfa boolean DEFAULT false,
    status boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    realm character varying(16) NOT NULL,
    allowed_login_channels jsonb,
    require_mfa_setup boolean,
    CONSTRAINT ck_client_policy_absolute_ttl_positive CHECK (((absolute_ttl_seconds IS NULL) OR (absolute_ttl_seconds > 0))),
    CONSTRAINT ck_client_policy_allowed_login_channels_array CHECK (((allowed_login_channels IS NULL) OR (jsonb_typeof(allowed_login_channels) = 'array'::text))),
    CONSTRAINT ck_client_policy_client_type CHECK (((client_type)::text = ANY ((ARRAY['admin-web'::character varying, 'admin-desktop'::character varying, 'miniapp'::character varying, 'mobile-app'::character varying])::text[]))),
    CONSTRAINT ck_client_policy_max_sessions CHECK ((max_sessions > 0)),
    CONSTRAINT ck_client_policy_max_sessions_positive CHECK (((max_sessions IS NULL) OR (max_sessions > 0))),
    CONSTRAINT ck_client_policy_on_new_login CHECK (((on_new_login)::text = ANY ((ARRAY['reject'::character varying, 'replace'::character varying, 'allow'::character varying])::text[]))),
    CONSTRAINT ck_client_policy_realm CHECK (((realm)::text = ANY ((ARRAY['admin'::character varying, 'app'::character varying])::text[]))),
    CONSTRAINT ck_client_policy_replace_scope CHECK (((replace_scope)::text = ANY ((ARRAY['same_client'::character varying, 'all_clients'::character varying])::text[]))),
    CONSTRAINT ck_client_policy_version_positive CHECK ((version > 0))
);


--
-- Name: auth_device_key; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.auth_device_key (
    id uuid DEFAULT uuidv7() NOT NULL,
    device_id text NOT NULL,
    key_id text NOT NULL,
    public_key text NOT NULL,
    device_label character varying(64),
    alg character varying(16) NOT NULL,
    status character varying(16) DEFAULT 'active'::character varying NOT NULL,
    user_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    last_used_at timestamp with time zone,
    revoked_at timestamp with time zone,
    expires_at timestamp with time zone,
    CONSTRAINT ck_device_key_alg CHECK (((alg)::text = 'ed25519'::text)),
    CONSTRAINT ck_device_key_device_label CHECK (((device_label IS NULL) OR ((device_label)::text !~ '[[:cntrl:]]'::text))),
    CONSTRAINT ck_device_key_revoked_at CHECK ((((status)::text = 'revoked'::text) = (revoked_at IS NOT NULL))),
    CONSTRAINT ck_device_key_status CHECK (((status)::text = ANY ((ARRAY['active'::character varying, 'rotated'::character varying, 'revoked'::character varying])::text[])))
);


--
-- Name: auth_refresh_token; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.auth_refresh_token (
    id uuid DEFAULT uuidv7() NOT NULL,
    jti text NOT NULL,
    user_id uuid NOT NULL,
    device_id text NOT NULL,
    encrypted_token text NOT NULL,
    expired_at timestamp with time zone NOT NULL,
    revoked boolean DEFAULT false NOT NULL,
    revoke_reason character varying(24),
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    session_id uuid,
    client_type character varying(24) DEFAULT 'admin-web'::character varying NOT NULL,
    realm character varying(16) DEFAULT 'admin'::character varying NOT NULL,
    absolute_expires_at timestamp with time zone,
    legacy_session_cleanup_pending boolean DEFAULT false NOT NULL,
    CONSTRAINT ck_refresh_token_revoke_reason CHECK (((revoke_reason)::text = ANY ((ARRAY['rotate'::character varying, 'updatePass'::character varying, 'resetPass'::character varying, 'updateEmail'::character varying, 'updatePhoneNumber'::character varying, 'forceQuitOnline'::character varying, 'forceQuitOffline'::character varying, 'currentRoleBanned'::character varying, 'currentUserBanned'::character varying, 'deviceBanned'::character varying, 'deviceHighRisk'::character varying, 'versionUpgrade'::character varying, 'userKickOther'::character varying])::text[]))),
    CONSTRAINT ck_rt_client_type CHECK (((client_type)::text = ANY ((ARRAY['admin-web'::character varying, 'admin-desktop'::character varying, 'miniapp'::character varying, 'mobile-app'::character varying])::text[]))),
    CONSTRAINT ck_rt_realm CHECK (((realm)::text = ANY ((ARRAY['admin'::character varying, 'app'::character varying])::text[])))
);


--
-- Name: migrations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.migrations (
    id integer NOT NULL,
    "timestamp" bigint NOT NULL,
    name character varying NOT NULL
);


--
-- Name: migrations_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.migrations_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: migrations_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.migrations_id_seq OWNED BY public.migrations.id;


--
-- Name: shared_area; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.shared_area (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    code character varying(12) NOT NULL,
    name text NOT NULL,
    pcode character varying(12) NOT NULL
);


--
-- Name: sys_deleted; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sys_deleted (
    id uuid DEFAULT uuidv7() NOT NULL,
    content jsonb NOT NULL,
    model_name text NOT NULL,
    collection_name text NOT NULL,
    deleted_id uuid NOT NULL,
    deleted_by uuid NOT NULL,
    log_operate_id uuid,
    deleted_at timestamp with time zone
);

ALTER TABLE ONLY public.sys_deleted FORCE ROW LEVEL SECURITY;


--
-- Name: sys_dept; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sys_dept (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    parent_id uuid,
    dept_code character varying(64) NOT NULL,
    dept_name text NOT NULL,
    leader text,
    phone text,
    email text,
    sort_order integer DEFAULT 0 NOT NULL,
    status character varying(16) DEFAULT 'enabled'::character varying NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ck_dept_status CHECK (((status)::text = ANY ((ARRAY['enabled'::character varying, 'disabled'::character varying])::text[])))
);


--
-- Name: sys_device; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sys_device (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    device_name text NOT NULL,
    device_id text NOT NULL,
    device_info jsonb NOT NULL,
    hardware_info jsonb,
    location_info jsonb,
    location_history jsonb DEFAULT '[]'::jsonb NOT NULL,
    sr_height integer,
    sr_width integer,
    vp_height integer,
    vp_width integer,
    ip text,
    ip_history text[] NOT NULL,
    active boolean DEFAULT false NOT NULL,
    locked boolean DEFAULT false NOT NULL,
    banned boolean DEFAULT false NOT NULL,
    private boolean DEFAULT false NOT NULL,
    geo_longitude double precision,
    geo_latitude double precision,
    risk_score smallint DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    stale boolean DEFAULT false NOT NULL,
    CONSTRAINT ck_device_device_id_form CHECK ((device_id ~ '^d1_[0-9a-f]{32}$'::text)),
    CONSTRAINT ck_device_risk_score CHECK (((risk_score >= 0) AND (risk_score <= 100)))
);


--
-- Name: sys_dict_data; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sys_dict_data (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    type_id uuid NOT NULL,
    label text NOT NULL,
    value text NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    status boolean DEFAULT true NOT NULL,
    tag_type character varying(8) DEFAULT 'primary'::character varying NOT NULL,
    description text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ck_dict_data_tag_type CHECK (((tag_type)::text = ANY ((ARRAY['primary'::character varying, 'info'::character varying, 'success'::character varying, 'warning'::character varying, 'error'::character varying])::text[])))
);


--
-- Name: sys_dict_type; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sys_dict_type (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name text NOT NULL,
    type text NOT NULL,
    status boolean DEFAULT true NOT NULL,
    description text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: sys_employee; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sys_employee (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    employee_no character varying(64) NOT NULL,
    employee_name text NOT NULL,
    dept_id uuid NOT NULL,
    post_id uuid,
    user_id uuid,
    entry_date timestamp with time zone NOT NULL,
    status character varying(16) DEFAULT 'active'::character varying NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ck_employee_status CHECK (((status)::text = ANY ((ARRAY['probation'::character varying, 'active'::character varying, 'resigned'::character varying])::text[])))
);

ALTER TABLE ONLY public.sys_employee FORCE ROW LEVEL SECURITY;


--
-- Name: sys_lang; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sys_lang (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    lang character varying(16) NOT NULL,
    description text,
    sort_order integer,
    status boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ck_sys_lang_lang CHECK (((lang)::text = ANY ((ARRAY['zh_CN'::character varying, 'en_US'::character varying])::text[])))
);


--
-- Name: sys_locale; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sys_locale (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    lang_id uuid NOT NULL,
    key text NOT NULL,
    value text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: sys_log_auth; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sys_log_auth (
    id uuid DEFAULT uuidv7() NOT NULL,
    ip text,
    location text,
    os text,
    browser text,
    user_id uuid,
    user_name text,
    identifier text,
    success boolean DEFAULT false NOT NULL,
    msg text,
    type character varying(16) NOT NULL,
    device_id text,
    authenticated_at timestamp with time zone DEFAULT now() NOT NULL,
    client_type character varying(24) DEFAULT 'admin-web'::character varying NOT NULL,
    realm character varying(16) DEFAULT 'admin'::character varying NOT NULL,
    CONSTRAINT ck_log_auth_client_type CHECK (((client_type)::text = ANY ((ARRAY['admin-web'::character varying, 'admin-desktop'::character varying, 'admin-mobile'::character varying, 'miniapp'::character varying, 'mobile-app'::character varying])::text[]))),
    CONSTRAINT ck_log_auth_realm CHECK (((realm)::text = ANY ((ARRAY['admin'::character varying, 'app'::character varying])::text[]))),
    CONSTRAINT ck_log_auth_type CHECK (((type)::text = ANY ((ARRAY['opaque'::character varying, 'qrcode'::character varying, 'otp'::character varying, 'emailAddress'::character varying, 'phoneNumber'::character varying, 'github'::character varying, 'gitee'::character varying, 'googleFedCM'::character varying, 'wechat'::character varying, 'device'::character varying, 'password'::character varying])::text[])))
);

ALTER TABLE ONLY public.sys_log_auth FORCE ROW LEVEL SECURITY;


--
-- Name: sys_log_operate; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sys_log_operate (
    id uuid DEFAULT uuidv7() NOT NULL,
    title text NOT NULL,
    action_type character varying(16) NOT NULL,
    operation character varying(32),
    method character varying(8),
    url text,
    http_version text,
    location text,
    os text,
    browser text,
    status_code integer,
    request_data jsonb,
    response_data jsonb,
    raw_request_data text,
    raw_response_data text,
    corresponding_ms integer,
    user_id uuid,
    user_name text,
    device_id text,
    ip text,
    invoking_method text,
    success boolean,
    snapshot_before jsonb,
    snapshot_after jsonb,
    operated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ck_log_operate_action_type CHECK (((action_type)::text = ANY ((ARRAY['OTHER'::character varying, 'CREATE'::character varying, 'UPDATE'::character varying, 'DELETE'::character varying, 'DELETE_MANY'::character varying, 'IMPORT'::character varying, 'EXPORT'::character varying, 'CLEAR'::character varying, 'REFRESH'::character varying, 'AUTH'::character varying])::text[]))),
    CONSTRAINT ck_log_operate_method CHECK (((method)::text = ANY ((ARRAY['GET'::character varying, 'POST'::character varying, 'PUT'::character varying, 'PATCH'::character varying, 'DELETE'::character varying, 'OPTIONS'::character varying, 'HEAD'::character varying])::text[]))),
    CONSTRAINT ck_log_operate_operation CHECK (((operation)::text = ANY ((ARRAY['deleted.recover'::character varying, 'appMonitorUser.forceQuit'::character varying, 'user.updatePassword'::character varying, 'user.clearPassword'::character varying, 'device.lock'::character varying, 'device.unlock'::character varying, 'device.ban'::character varying, 'device.unban'::character varying, 'appSetting.refreshCache'::character varying, 'auth.opaque.changePassword'::character varying, 'user.lock.reset'::character varying])::text[])))
);

ALTER TABLE ONLY public.sys_log_operate FORCE ROW LEVEL SECURITY;


--
-- Name: sys_menu; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sys_menu (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    pid uuid,
    type character varying(8) DEFAULT 'catalog'::character varying NOT NULL,
    path text,
    name text,
    component text,
    title text,
    icon text,
    sort_order integer,
    ternal character varying(8) DEFAULT 'none'::character varying NOT NULL,
    url text,
    is_show boolean DEFAULT true NOT NULL,
    cache boolean DEFAULT false NOT NULL,
    status boolean DEFAULT true NOT NULL,
    affix boolean DEFAULT false NOT NULL,
    permission text,
    menu_active_name text,
    menu_active_same_tab boolean DEFAULT false NOT NULL,
    badge text,
    active_icon text,
    "position" boolean DEFAULT false NOT NULL,
    leave_tip boolean DEFAULT false NOT NULL,
    mask_url boolean DEFAULT false NOT NULL,
    hijack_refresh boolean DEFAULT false NOT NULL,
    watermark jsonb,
    transition character varying(32) DEFAULT 'fade'::character varying NOT NULL,
    cache_key_strategy character varying(8),
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    realm character varying(16) DEFAULT 'admin'::character varying NOT NULL,
    CONSTRAINT ck_menu_cache_key_strategy CHECK (((cache_key_strategy)::text = ANY ((ARRAY['name'::character varying, 'path'::character varying, 'custom'::character varying])::text[]))),
    CONSTRAINT ck_menu_ternal CHECK (((ternal)::text = ANY ((ARRAY['none'::character varying, 'internal'::character varying, 'external'::character varying])::text[]))),
    CONSTRAINT ck_menu_type CHECK (((type)::text = ANY ((ARRAY['catalog'::character varying, 'menu'::character varying, 'element'::character varying])::text[]))),
    CONSTRAINT ck_sys_menu_realm CHECK (((realm)::text = ANY ((ARRAY['admin'::character varying, 'app'::character varying])::text[])))
);


--
-- Name: sys_policy_mode; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sys_policy_mode (
    policy_key character varying(128) NOT NULL,
    scope_key text DEFAULT '{}'::text NOT NULL,
    scope jsonb DEFAULT '{}'::jsonb NOT NULL,
    mode character varying(16) DEFAULT 'enforce'::character varying NOT NULL,
    reason text,
    expires_at timestamp with time zone,
    version integer DEFAULT 1 NOT NULL,
    updated_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ck_policy_mode_mode CHECK (((mode)::text = ANY ((ARRAY['enforce'::character varying, 'observe'::character varying])::text[]))),
    CONSTRAINT ck_policy_mode_version_positive CHECK ((version > 0))
);


--
-- Name: sys_policy_revision; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sys_policy_revision (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    kind character varying(24) DEFAULT 'family-value'::character varying NOT NULL,
    policy_key character varying(128) NOT NULL,
    scope jsonb DEFAULT '{}'::jsonb NOT NULL,
    scope_key text DEFAULT '{}'::text NOT NULL,
    before jsonb,
    after jsonb,
    actor_id uuid,
    actor_name text,
    reason text NOT NULL,
    mode character varying(16) DEFAULT 'enforce'::character varying NOT NULL,
    effective_at timestamp with time zone DEFAULT now() NOT NULL,
    expires_at timestamp with time zone,
    version integer NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ck_policy_revision_kind CHECK (((kind)::text = ANY ((ARRAY['client-policy'::character varying, 'family-value'::character varying, 'mode'::character varying])::text[]))),
    CONSTRAINT ck_policy_revision_mode CHECK (((mode)::text = ANY ((ARRAY['enforce'::character varying, 'observe'::character varying])::text[]))),
    CONSTRAINT ck_policy_revision_version_nonnegative CHECK ((version >= 0))
);


--
-- Name: sys_policy_value; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sys_policy_value (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    policy_key character varying(128) NOT NULL,
    value jsonb NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    updated_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ck_policy_value_version_positive CHECK ((version > 0))
);


--
-- Name: sys_post; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sys_post (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    post_code character varying(64) NOT NULL,
    post_name text NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    status character varying(16) DEFAULT 'enabled'::character varying NOT NULL,
    remark text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ck_post_status CHECK (((status)::text = ANY ((ARRAY['enabled'::character varying, 'disabled'::character varying])::text[])))
);


--
-- Name: sys_role; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sys_role (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    role_name text NOT NULL,
    description text,
    sort_order integer,
    status boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    data_scope smallint DEFAULT 1 NOT NULL,
    realm character varying(16) DEFAULT 'admin'::character varying NOT NULL,
    CONSTRAINT ck_role_data_scope CHECK ((data_scope = ANY (ARRAY[1, 2, 3, 4, 5, 6]))),
    CONSTRAINT ck_sys_role_realm CHECK (((realm)::text = ANY ((ARRAY['admin'::character varying, 'app'::character varying])::text[])))
);


--
-- Name: COLUMN sys_role.data_scope; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.sys_role.data_scope IS '数据权限档位：1=ALL 2=CUSTOM(部门清单) 3=DEPT 4=DEPT_AND_CHILD 5=SELF 6=DEPT_OR_SELF（data-scope-phase2-3-plan.md §1.1）';


--
-- Name: sys_role_dept; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sys_role_dept (
    role_id uuid NOT NULL,
    dept_id uuid NOT NULL
);


--
-- Name: sys_role_menu; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sys_role_menu (
    role_id uuid NOT NULL,
    menu_id uuid NOT NULL
);


--
-- Name: sys_user; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sys_user (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_name text,
    nick_name text,
    age integer,
    gender smallint DEFAULT 9 NOT NULL,
    avatar text,
    description text,
    status boolean DEFAULT true NOT NULL,
    role_mode character varying(16) DEFAULT 'switchable'::character varying NOT NULL,
    current_role_id uuid,
    mfa_setup boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    dept_id uuid,
    realm character varying(16) DEFAULT 'admin'::character varying NOT NULL,
    CONSTRAINT ck_sys_user_realm CHECK (((realm)::text = ANY ((ARRAY['admin'::character varying, 'app'::character varying])::text[]))),
    CONSTRAINT ck_user_age CHECK ((age > 0)),
    CONSTRAINT ck_user_gender CHECK ((gender = ANY (ARRAY[0, 1, 2, 9]))),
    CONSTRAINT ck_user_role_mode CHECK (((role_mode)::text = ANY ((ARRAY['switchable'::character varying, 'combinable'::character varying])::text[])))
);

ALTER TABLE ONLY public.sys_user FORCE ROW LEVEL SECURITY;


--
-- Name: COLUMN sys_user.dept_id; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.sys_user.dept_id IS '所属部门（数据权限 DEPT 档位的解析输入；NULL = 无部门，DEPT 档位默认拒绝）';


--
-- Name: sys_user_device; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sys_user_device (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    device_name text,
    user_id uuid NOT NULL,
    device_id text NOT NULL,
    link boolean DEFAULT false NOT NULL,
    locked boolean DEFAULT false NOT NULL,
    last_active_at timestamp with time zone,
    trusted boolean DEFAULT false NOT NULL,
    trusted_expired_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: sys_user_identity; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sys_user_identity (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    type character varying(16) NOT NULL,
    purpose character varying(8) NOT NULL,
    value text NOT NULL,
    value_hash text NOT NULL,
    masked_value text NOT NULL,
    verified boolean DEFAULT false NOT NULL,
    verified_at timestamp with time zone,
    is_primary boolean DEFAULT true NOT NULL,
    status boolean DEFAULT true NOT NULL,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ck_user_identity_purpose CHECK (((purpose)::text = ANY ((ARRAY['login'::character varying, 'security'::character varying])::text[]))),
    CONSTRAINT ck_user_identity_type CHECK (((type)::text = ANY ((ARRAY['phoneNumber'::character varying, 'emailAddress'::character varying, 'idCard'::character varying, 'password'::character varying])::text[])))
);


--
-- Name: sys_user_lock; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sys_user_lock (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    lock_route jsonb DEFAULT '{}'::jsonb NOT NULL,
    lock_pwd_hash text,
    lock_mode character varying(8) DEFAULT 'default'::character varying NOT NULL,
    lock_idle_sec integer DEFAULT 600 NOT NULL,
    lock_security_sec integer DEFAULT 60 NOT NULL,
    lock_cross_device boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    lock_pwd_fail_count integer DEFAULT 0 NOT NULL,
    lock_pwd_locked_until timestamp with time zone,
    lock_pwd_updated_at timestamp with time zone,
    CONSTRAINT ck_user_lock_mode CHECK (((lock_mode)::text = ANY ((ARRAY['default'::character varying, 'idle'::character varying, 'security'::character varying])::text[])))
);


--
-- Name: sys_user_mfa; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sys_user_mfa (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    type character varying(8) NOT NULL,
    device_id text NOT NULL,
    name text NOT NULL,
    totp_secret_ciphertext text,
    webauthn_credential_id text,
    webauthn_public_key text,
    webauthn_counter bigint DEFAULT 0 NOT NULL,
    webauthn_transports text[] DEFAULT '{}'::text[] NOT NULL,
    phone_number_ciphertext text,
    backup_codes_ciphertext text[] DEFAULT '{}'::text[] NOT NULL,
    status boolean DEFAULT true NOT NULL,
    last_used_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ck_user_mfa_type CHECK (((type)::text = ANY ((ARRAY['totp'::character varying, 'webauthn'::character varying])::text[]))),
    CONSTRAINT ck_user_mfa_webauthn_transports CHECK ((webauthn_transports <@ ARRAY['usb'::text, 'ble'::text, 'nfc'::text, 'internal'::text, 'hybrid'::text]))
);


--
-- Name: sys_user_oauth; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sys_user_oauth (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    provider character varying(16) NOT NULL,
    provider_id text NOT NULL,
    status boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ck_user_oauth_provider CHECK (((provider)::text = ANY ((ARRAY['google-one-tap'::character varying, 'gitee'::character varying, 'github'::character varying])::text[])))
);


--
-- Name: sys_user_preference; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sys_user_preference (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    font_size smallint DEFAULT 14 NOT NULL,
    dark boolean DEFAULT false NOT NULL,
    reduced_motion boolean DEFAULT false NOT NULL,
    color_mode character varying(20) DEFAULT 'default'::character varying NOT NULL,
    cvd character varying(20),
    locale character varying(16) DEFAULT 'zh_CN'::character varying NOT NULL,
    layout_mode character varying(16) DEFAULT 'left-menu'::character varying NOT NULL,
    layout jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ck_user_preference_color_mode CHECK (((color_mode)::text = ANY ((ARRAY['default'::character varying, 'cafe'::character varying, 'contrast'::character varying, 'grayscale'::character varying, 'grayscale-inverted'::character varying, 'inverted'::character varying])::text[]))),
    CONSTRAINT ck_user_preference_cvd CHECK (((cvd)::text = ANY ((ARRAY['default'::character varying, 'protanopia'::character varying, 'deuteranopia'::character varying, 'tritanopia'::character varying, 'achromatopsia'::character varying])::text[]))),
    CONSTRAINT ck_user_preference_font_size CHECK ((font_size = ANY (ARRAY[10, 12, 14, 16, 20]))),
    CONSTRAINT ck_user_preference_layout_mode CHECK (((layout_mode)::text = ANY ((ARRAY['left-menu'::character varying, 'top-menu'::character varying])::text[])))
);


--
-- Name: sys_user_role; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sys_user_role (
    user_id uuid NOT NULL,
    role_id uuid NOT NULL
);


--
-- Name: sys_user_wechat; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sys_user_wechat (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    app_id character varying(64) NOT NULL,
    openid character varying(128) NOT NULL,
    unionid character varying(128),
    status boolean DEFAULT true NOT NULL,
    last_login_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: migrations id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.migrations ALTER COLUMN id SET DEFAULT nextval('public.migrations_id_seq'::regclass);


--
-- Name: migrations PK_8c82d7f526340ab734260ea46be; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.migrations
    ADD CONSTRAINT "PK_8c82d7f526340ab734260ea46be" PRIMARY KEY (id);


--
-- Name: auth_client_policy auth_client_policy_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.auth_client_policy
    ADD CONSTRAINT auth_client_policy_pkey PRIMARY KEY (id);


--
-- Name: app_demo pk_app_demo; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.app_demo
    ADD CONSTRAINT pk_app_demo PRIMARY KEY (id);


--
-- Name: app_error pk_app_error; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.app_error
    ADD CONSTRAINT pk_app_error PRIMARY KEY (id);


--
-- Name: app_key pk_app_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.app_key
    ADD CONSTRAINT pk_app_key PRIMARY KEY (id);


--
-- Name: app_monitor_user pk_app_monitor_user; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.app_monitor_user
    ADD CONSTRAINT pk_app_monitor_user PRIMARY KEY (id);


--
-- Name: app_setting pk_app_setting; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.app_setting
    ADD CONSTRAINT pk_app_setting PRIMARY KEY (id);


--
-- Name: auth_device_key pk_auth_device_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.auth_device_key
    ADD CONSTRAINT pk_auth_device_key PRIMARY KEY (id);


--
-- Name: auth_refresh_token pk_auth_refresh_token; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.auth_refresh_token
    ADD CONSTRAINT pk_auth_refresh_token PRIMARY KEY (id);


--
-- Name: shared_area pk_shared_area; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shared_area
    ADD CONSTRAINT pk_shared_area PRIMARY KEY (id);


--
-- Name: sys_deleted pk_sys_deleted; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sys_deleted
    ADD CONSTRAINT pk_sys_deleted PRIMARY KEY (id);


--
-- Name: sys_dept pk_sys_dept; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sys_dept
    ADD CONSTRAINT pk_sys_dept PRIMARY KEY (id);


--
-- Name: sys_device pk_sys_device; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sys_device
    ADD CONSTRAINT pk_sys_device PRIMARY KEY (id);


--
-- Name: sys_dict_data pk_sys_dict_data; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sys_dict_data
    ADD CONSTRAINT pk_sys_dict_data PRIMARY KEY (id);


--
-- Name: sys_dict_type pk_sys_dict_type; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sys_dict_type
    ADD CONSTRAINT pk_sys_dict_type PRIMARY KEY (id);


--
-- Name: sys_employee pk_sys_employee; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sys_employee
    ADD CONSTRAINT pk_sys_employee PRIMARY KEY (id);


--
-- Name: sys_lang pk_sys_lang; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sys_lang
    ADD CONSTRAINT pk_sys_lang PRIMARY KEY (id);


--
-- Name: sys_locale pk_sys_locale; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sys_locale
    ADD CONSTRAINT pk_sys_locale PRIMARY KEY (id);


--
-- Name: sys_log_auth pk_sys_log_auth; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sys_log_auth
    ADD CONSTRAINT pk_sys_log_auth PRIMARY KEY (id);


--
-- Name: sys_log_operate pk_sys_log_operate; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sys_log_operate
    ADD CONSTRAINT pk_sys_log_operate PRIMARY KEY (id);


--
-- Name: sys_menu pk_sys_menu; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sys_menu
    ADD CONSTRAINT pk_sys_menu PRIMARY KEY (id);


--
-- Name: sys_post pk_sys_post; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sys_post
    ADD CONSTRAINT pk_sys_post PRIMARY KEY (id);


--
-- Name: sys_role pk_sys_role; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sys_role
    ADD CONSTRAINT pk_sys_role PRIMARY KEY (id);


--
-- Name: sys_role_dept pk_sys_role_dept; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sys_role_dept
    ADD CONSTRAINT pk_sys_role_dept PRIMARY KEY (role_id, dept_id);


--
-- Name: sys_role_menu pk_sys_role_menu; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sys_role_menu
    ADD CONSTRAINT pk_sys_role_menu PRIMARY KEY (role_id, menu_id);


--
-- Name: sys_user pk_sys_user; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sys_user
    ADD CONSTRAINT pk_sys_user PRIMARY KEY (id);


--
-- Name: sys_user_device pk_sys_user_device; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sys_user_device
    ADD CONSTRAINT pk_sys_user_device PRIMARY KEY (id);


--
-- Name: sys_user_identity pk_sys_user_identity; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sys_user_identity
    ADD CONSTRAINT pk_sys_user_identity PRIMARY KEY (id);


--
-- Name: sys_user_lock pk_sys_user_lock; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sys_user_lock
    ADD CONSTRAINT pk_sys_user_lock PRIMARY KEY (id);


--
-- Name: sys_user_mfa pk_sys_user_mfa; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sys_user_mfa
    ADD CONSTRAINT pk_sys_user_mfa PRIMARY KEY (id);


--
-- Name: sys_user_oauth pk_sys_user_oauth; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sys_user_oauth
    ADD CONSTRAINT pk_sys_user_oauth PRIMARY KEY (id);


--
-- Name: sys_user_preference pk_sys_user_preference; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sys_user_preference
    ADD CONSTRAINT pk_sys_user_preference PRIMARY KEY (id);


--
-- Name: sys_user_role pk_sys_user_role; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sys_user_role
    ADD CONSTRAINT pk_sys_user_role PRIMARY KEY (user_id, role_id);


--
-- Name: sys_policy_mode sys_policy_mode_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sys_policy_mode
    ADD CONSTRAINT sys_policy_mode_pkey PRIMARY KEY (policy_key, scope_key);


--
-- Name: sys_policy_revision sys_policy_revision_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sys_policy_revision
    ADD CONSTRAINT sys_policy_revision_pkey PRIMARY KEY (id);


--
-- Name: sys_policy_value sys_policy_value_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sys_policy_value
    ADD CONSTRAINT sys_policy_value_pkey PRIMARY KEY (id);


--
-- Name: sys_user_wechat sys_user_wechat_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sys_user_wechat
    ADD CONSTRAINT sys_user_wechat_pkey PRIMARY KEY (id);


--
-- Name: idx_app_key_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_app_key_status ON public.app_key USING btree (status);


--
-- Name: idx_area_pcode; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_area_pcode ON public.shared_area USING btree (pcode);


--
-- Name: idx_deleted_by; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_deleted_by ON public.sys_deleted USING btree (deleted_by);


--
-- Name: idx_deleted_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_deleted_id ON public.sys_deleted USING btree (deleted_id);


--
-- Name: idx_deleted_model_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_deleted_model_at ON public.sys_deleted USING btree (model_name, deleted_at DESC);


--
-- Name: idx_demo_created_by; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_demo_created_by ON public.app_demo USING btree (created_by) WHERE (created_by IS NOT NULL);


--
-- Name: idx_demo_dept; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_demo_dept ON public.app_demo USING btree (dept_id) WHERE (dept_id IS NOT NULL);


--
-- Name: idx_dept_parent; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_dept_parent ON public.sys_dept USING btree (parent_id) WHERE (parent_id IS NOT NULL);


--
-- Name: idx_device_created_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_device_created_at ON public.sys_device USING btree (created_at DESC);


--
-- Name: idx_device_key_device; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_device_key_device ON public.auth_device_key USING btree (device_id);


--
-- Name: idx_device_key_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_device_key_user ON public.auth_device_key USING btree (user_id);


--
-- Name: idx_device_stale; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_device_stale ON public.sys_device USING btree (updated_at) WHERE (stale = true);


--
-- Name: idx_dict_data_type_order; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_dict_data_type_order ON public.sys_dict_data USING btree (type_id, sort_order);


--
-- Name: idx_dict_type_created_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_dict_type_created_at ON public.sys_dict_type USING btree (created_at DESC);


--
-- Name: idx_employee_dept; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_employee_dept ON public.sys_employee USING btree (dept_id);


--
-- Name: idx_employee_post; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_employee_post ON public.sys_employee USING btree (post_id) WHERE (post_id IS NOT NULL);


--
-- Name: idx_error_created_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_error_created_at ON public.app_error USING btree (created_at DESC);


--
-- Name: idx_error_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_error_user ON public.app_error USING btree (user_id);


--
-- Name: idx_identity_type_hash; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_identity_type_hash ON public.sys_user_identity USING btree (type, value_hash);


--
-- Name: idx_locale_key; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_locale_key ON public.sys_locale USING btree (key);


--
-- Name: idx_locale_key_trgm; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_locale_key_trgm ON public.sys_locale USING gin (key public.gin_trgm_ops);


--
-- Name: idx_log_auth_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_log_auth_at ON public.sys_log_auth USING btree (authenticated_at DESC);


--
-- Name: idx_log_auth_device; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_log_auth_device ON public.sys_log_auth USING btree (device_id);


--
-- Name: idx_log_auth_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_log_auth_user ON public.sys_log_auth USING btree (user_id);


--
-- Name: idx_log_operate_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_log_operate_at ON public.sys_log_operate USING btree (operated_at DESC);


--
-- Name: idx_log_operate_device; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_log_operate_device ON public.sys_log_operate USING btree (device_id);


--
-- Name: idx_log_operate_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_log_operate_user ON public.sys_log_operate USING btree (user_id);


--
-- Name: idx_menu_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_menu_id ON public.sys_role_menu USING btree (menu_id);


--
-- Name: idx_menu_pid; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_menu_pid ON public.sys_menu USING btree (pid) WHERE (pid IS NOT NULL);


--
-- Name: idx_menu_status_sort_order; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_menu_status_sort_order ON public.sys_menu USING btree (status, sort_order);


--
-- Name: idx_monitor_device; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_monitor_device ON public.app_monitor_user USING btree (device_id);


--
-- Name: idx_monitor_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_monitor_user ON public.app_monitor_user USING btree (user_id);


--
-- Name: idx_monitor_visitor; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_monitor_visitor ON public.app_monitor_user USING btree (visitor_id);


--
-- Name: idx_oauth_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_oauth_user ON public.sys_user_oauth USING btree (user_id);


--
-- Name: idx_policy_mode_policy_key; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_policy_mode_policy_key ON public.sys_policy_mode USING btree (policy_key);


--
-- Name: idx_policy_revision_created_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_policy_revision_created_at ON public.sys_policy_revision USING btree (created_at);


--
-- Name: idx_policy_revision_policy_key; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_policy_revision_policy_key ON public.sys_policy_revision USING btree (policy_key);


--
-- Name: idx_policy_revision_scope_key; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_policy_revision_scope_key ON public.sys_policy_revision USING btree (scope_key);


--
-- Name: idx_policy_revision_version; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_policy_revision_version ON public.sys_policy_revision USING btree (version);


--
-- Name: idx_post_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_post_status ON public.sys_post USING btree (status);


--
-- Name: idx_role_created_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_role_created_at ON public.sys_role USING btree (created_at DESC);


--
-- Name: idx_role_dept_dept; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_role_dept_dept ON public.sys_role_dept USING btree (dept_id);


--
-- Name: idx_role_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_role_id ON public.sys_user_role USING btree (role_id);


--
-- Name: idx_rt_active_expired; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_rt_active_expired ON public.auth_refresh_token USING btree (expired_at) WHERE (revoked = false);


--
-- Name: idx_rt_device; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_rt_device ON public.auth_refresh_token USING btree (device_id);


--
-- Name: idx_rt_expired; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_rt_expired ON public.auth_refresh_token USING btree (expired_at);


--
-- Name: idx_rt_legacy_cleanup_pending; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_rt_legacy_cleanup_pending ON public.auth_refresh_token USING btree (created_at, id) WHERE (legacy_session_cleanup_pending = true);


--
-- Name: idx_rt_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_rt_user ON public.auth_refresh_token USING btree (user_id);


--
-- Name: idx_sys_menu_realm; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_sys_menu_realm ON public.sys_menu USING btree (realm);


--
-- Name: idx_user_created_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_user_created_at ON public.sys_user USING btree (created_at DESC);


--
-- Name: idx_user_current_role; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_user_current_role ON public.sys_user USING btree (current_role_id);


--
-- Name: idx_user_dept; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_user_dept ON public.sys_user USING btree (dept_id) WHERE (dept_id IS NOT NULL);


--
-- Name: idx_user_device_created_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_user_device_created_at ON public.sys_user_device USING btree (created_at DESC);


--
-- Name: idx_user_device_device; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_user_device_device ON public.sys_user_device USING btree (device_id);


--
-- Name: idx_user_mfa_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_user_mfa_user ON public.sys_user_mfa USING btree (user_id);


--
-- Name: idx_user_wechat_unionid; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_user_wechat_unionid ON public.sys_user_wechat USING btree (unionid) WHERE (unionid IS NOT NULL);


--
-- Name: idx_user_wechat_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_user_wechat_user ON public.sys_user_wechat USING btree (user_id);


--
-- Name: uq_area_code; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_area_code ON public.shared_area USING btree (code);


--
-- Name: uq_client_policy_realm_client_type; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_client_policy_realm_client_type ON public.auth_client_policy USING btree (realm, client_type);


--
-- Name: uq_demo_phone_number; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_demo_phone_number ON public.app_demo USING btree (demo_phone_number);


--
-- Name: uq_demo_string; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_demo_string ON public.app_demo USING btree (demo_string);


--
-- Name: uq_dept_code; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_dept_code ON public.sys_dept USING btree (dept_code);


--
-- Name: uq_device_id; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_device_id ON public.sys_device USING btree (device_id);


--
-- Name: uq_device_key_active_device; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_device_key_active_device ON public.auth_device_key USING btree (device_id) WHERE ((status)::text = 'active'::text);


--
-- Name: uq_device_key_key_id; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_device_key_key_id ON public.auth_device_key USING btree (key_id);


--
-- Name: uq_device_name; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_device_name ON public.sys_device USING btree (device_name);


--
-- Name: uq_dict_type; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_dict_type ON public.sys_dict_type USING btree (type);


--
-- Name: uq_employee_no; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_employee_no ON public.sys_employee USING btree (employee_no);


--
-- Name: uq_employee_user; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_employee_user ON public.sys_employee USING btree (user_id) WHERE (user_id IS NOT NULL);


--
-- Name: uq_identity; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_identity ON public.sys_user_identity USING btree (user_id, type, purpose);


--
-- Name: uq_identity_login_hash; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_identity_login_hash ON public.sys_user_identity USING btree (type, purpose, value_hash) WHERE (((purpose)::text = 'login'::text) AND ((type)::text = ANY ((ARRAY['phoneNumber'::character varying, 'emailAddress'::character varying])::text[])));


--
-- Name: uq_jti; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_jti ON public.auth_refresh_token USING btree (jti);


--
-- Name: uq_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_key ON public.app_key USING btree (key);


--
-- Name: uq_lang; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_lang ON public.sys_lang USING btree (lang);


--
-- Name: uq_locale_lang_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_locale_lang_key ON public.sys_locale USING btree (lang_id, key);


--
-- Name: uq_menu_realm_name; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_menu_realm_name ON public.sys_menu USING btree (realm, name) WHERE (name IS NOT NULL);


--
-- Name: uq_oauth; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_oauth ON public.sys_user_oauth USING btree (provider, provider_id);


--
-- Name: uq_policy_revision_kind_key_scope_version; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_policy_revision_kind_key_scope_version ON public.sys_policy_revision USING btree (kind, policy_key, scope_key, version);


--
-- Name: uq_policy_value_policy_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_policy_value_policy_key ON public.sys_policy_value USING btree (policy_key);


--
-- Name: uq_post_code; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_post_code ON public.sys_post USING btree (post_code);


--
-- Name: uq_rt_active_device_user; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_rt_active_device_user ON public.auth_refresh_token USING btree (user_id, device_id, client_type) WHERE (revoked = false);


--
-- Name: uq_setting_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_setting_key ON public.app_setting USING btree (setting_key);


--
-- Name: uq_sys_role_realm_name; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_sys_role_realm_name ON public.sys_role USING btree (realm, role_name);


--
-- Name: uq_user_device; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_user_device ON public.sys_user_device USING btree (user_id, device_id);


--
-- Name: uq_user_lock_user; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_user_lock_user ON public.sys_user_lock USING btree (user_id);


--
-- Name: uq_user_mfa_credential; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_user_mfa_credential ON public.sys_user_mfa USING btree (webauthn_credential_id) WHERE (webauthn_credential_id IS NOT NULL);


--
-- Name: uq_user_mfa_totp_device; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_user_mfa_totp_device ON public.sys_user_mfa USING btree (user_id, type, device_id) WHERE ((type)::text = 'totp'::text);


--
-- Name: uq_user_name; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_user_name ON public.sys_user USING btree (user_name) WHERE (user_name IS NOT NULL);


--
-- Name: uq_user_preference_user; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_user_preference_user ON public.sys_user_preference USING btree (user_id);


--
-- Name: uq_user_wechat_app_openid; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_user_wechat_app_openid ON public.sys_user_wechat USING btree (app_id, openid);


--
-- Name: app_demo fk_demo_dept; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.app_demo
    ADD CONSTRAINT fk_demo_dept FOREIGN KEY (dept_id) REFERENCES public.sys_dept(id) ON DELETE RESTRICT;


--
-- Name: sys_dept fk_dept_parent; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sys_dept
    ADD CONSTRAINT fk_dept_parent FOREIGN KEY (parent_id) REFERENCES public.sys_dept(id) ON DELETE RESTRICT;


--
-- Name: sys_dict_data fk_dict_data_type; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sys_dict_data
    ADD CONSTRAINT fk_dict_data_type FOREIGN KEY (type_id) REFERENCES public.sys_dict_type(id) ON DELETE CASCADE;


--
-- Name: sys_employee fk_employee_dept; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sys_employee
    ADD CONSTRAINT fk_employee_dept FOREIGN KEY (dept_id) REFERENCES public.sys_dept(id) ON DELETE RESTRICT;


--
-- Name: sys_employee fk_employee_post; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sys_employee
    ADD CONSTRAINT fk_employee_post FOREIGN KEY (post_id) REFERENCES public.sys_post(id) ON DELETE RESTRICT;


--
-- Name: sys_locale fk_locale_lang; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sys_locale
    ADD CONSTRAINT fk_locale_lang FOREIGN KEY (lang_id) REFERENCES public.sys_lang(id) ON DELETE CASCADE;


--
-- Name: sys_menu fk_menu_pid; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sys_menu
    ADD CONSTRAINT fk_menu_pid FOREIGN KEY (pid) REFERENCES public.sys_menu(id) ON DELETE RESTRICT;


--
-- Name: sys_role_dept fk_role_dept_dept; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sys_role_dept
    ADD CONSTRAINT fk_role_dept_dept FOREIGN KEY (dept_id) REFERENCES public.sys_dept(id) ON DELETE CASCADE;


--
-- Name: sys_role_dept fk_role_dept_role; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sys_role_dept
    ADD CONSTRAINT fk_role_dept_role FOREIGN KEY (role_id) REFERENCES public.sys_role(id) ON DELETE CASCADE;


--
-- Name: sys_role_menu fk_role_menu_menu; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sys_role_menu
    ADD CONSTRAINT fk_role_menu_menu FOREIGN KEY (menu_id) REFERENCES public.sys_menu(id) ON DELETE CASCADE;


--
-- Name: sys_role_menu fk_role_menu_role; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sys_role_menu
    ADD CONSTRAINT fk_role_menu_role FOREIGN KEY (role_id) REFERENCES public.sys_role(id) ON DELETE CASCADE;


--
-- Name: auth_refresh_token fk_rt_device; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.auth_refresh_token
    ADD CONSTRAINT fk_rt_device FOREIGN KEY (device_id) REFERENCES public.sys_device(device_id) ON DELETE CASCADE;


--
-- Name: auth_refresh_token fk_rt_user; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.auth_refresh_token
    ADD CONSTRAINT fk_rt_user FOREIGN KEY (user_id) REFERENCES public.sys_user(id) ON DELETE CASCADE;


--
-- Name: sys_user fk_user_current_role; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sys_user
    ADD CONSTRAINT fk_user_current_role FOREIGN KEY (current_role_id) REFERENCES public.sys_role(id) ON DELETE SET NULL;


--
-- Name: sys_user fk_user_dept; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sys_user
    ADD CONSTRAINT fk_user_dept FOREIGN KEY (dept_id) REFERENCES public.sys_dept(id) ON DELETE RESTRICT;


--
-- Name: sys_user_device fk_user_device_device; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sys_user_device
    ADD CONSTRAINT fk_user_device_device FOREIGN KEY (device_id) REFERENCES public.sys_device(device_id) ON DELETE CASCADE;


--
-- Name: sys_user_device fk_user_device_user; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sys_user_device
    ADD CONSTRAINT fk_user_device_user FOREIGN KEY (user_id) REFERENCES public.sys_user(id) ON DELETE CASCADE;


--
-- Name: sys_user_identity fk_user_identity_user; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sys_user_identity
    ADD CONSTRAINT fk_user_identity_user FOREIGN KEY (user_id) REFERENCES public.sys_user(id) ON DELETE CASCADE;


--
-- Name: sys_user_lock fk_user_lock_user; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sys_user_lock
    ADD CONSTRAINT fk_user_lock_user FOREIGN KEY (user_id) REFERENCES public.sys_user(id) ON DELETE CASCADE;


--
-- Name: sys_user_mfa fk_user_mfa_user; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sys_user_mfa
    ADD CONSTRAINT fk_user_mfa_user FOREIGN KEY (user_id) REFERENCES public.sys_user(id) ON DELETE CASCADE;


--
-- Name: sys_user_oauth fk_user_oauth_user; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sys_user_oauth
    ADD CONSTRAINT fk_user_oauth_user FOREIGN KEY (user_id) REFERENCES public.sys_user(id) ON DELETE CASCADE;


--
-- Name: sys_user_preference fk_user_preference_user; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sys_user_preference
    ADD CONSTRAINT fk_user_preference_user FOREIGN KEY (user_id) REFERENCES public.sys_user(id) ON DELETE CASCADE;


--
-- Name: sys_user_role fk_user_role_role; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sys_user_role
    ADD CONSTRAINT fk_user_role_role FOREIGN KEY (role_id) REFERENCES public.sys_role(id) ON DELETE CASCADE;


--
-- Name: sys_user_role fk_user_role_user; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sys_user_role
    ADD CONSTRAINT fk_user_role_user FOREIGN KEY (user_id) REFERENCES public.sys_user(id) ON DELETE CASCADE;


--
-- Name: sys_user_wechat sys_user_wechat_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sys_user_wechat
    ADD CONSTRAINT sys_user_wechat_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.sys_user(id) ON DELETE CASCADE;


--
-- Name: app_demo; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.app_demo ENABLE ROW LEVEL SECURITY;

--
-- Name: app_monitor_user; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.app_monitor_user ENABLE ROW LEVEL SECURITY;

--
-- Name: app_demo p_data_scope_access; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY p_data_scope_access ON public.app_demo TO walnut_app USING (true) WITH CHECK (true);


--
-- Name: app_monitor_user p_data_scope_access; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY p_data_scope_access ON public.app_monitor_user TO walnut_app USING (true) WITH CHECK (true);


--
-- Name: sys_deleted p_data_scope_access; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY p_data_scope_access ON public.sys_deleted TO walnut_app USING (true) WITH CHECK (true);


--
-- Name: sys_employee p_data_scope_access; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY p_data_scope_access ON public.sys_employee TO walnut_app USING (true) WITH CHECK (true);


--
-- Name: sys_log_auth p_data_scope_access; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY p_data_scope_access ON public.sys_log_auth TO walnut_app USING (true) WITH CHECK (true);


--
-- Name: sys_log_operate p_data_scope_access; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY p_data_scope_access ON public.sys_log_operate TO walnut_app USING (true) WITH CHECK (true);


--
-- Name: sys_user p_data_scope_access; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY p_data_scope_access ON public.sys_user TO walnut_app USING (true) WITH CHECK (true);


--
-- Name: app_demo p_data_scope_ceiling; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY p_data_scope_ceiling ON public.app_demo AS RESTRICTIVE TO walnut_app USING ((app.data_scope_allow_all() OR (created_by = app.data_scope_user_id()) OR (dept_id = ANY (app.data_scope_dept_ids())))) WITH CHECK ((app.data_scope_allow_all() OR (created_by = app.data_scope_user_id()) OR (dept_id = ANY (app.data_scope_dept_ids()))));


--
-- Name: app_monitor_user p_data_scope_ceiling; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY p_data_scope_ceiling ON public.app_monitor_user AS RESTRICTIVE TO walnut_app USING ((app.data_scope_allow_all() OR (user_id = app.data_scope_user_id()) OR (user_id IS NULL))) WITH CHECK ((app.data_scope_allow_all() OR (user_id = app.data_scope_user_id()) OR (user_id IS NULL)));


--
-- Name: sys_deleted p_data_scope_ceiling; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY p_data_scope_ceiling ON public.sys_deleted AS RESTRICTIVE TO walnut_app USING ((app.data_scope_allow_all() OR (deleted_by = app.data_scope_user_id()))) WITH CHECK ((app.data_scope_allow_all() OR (deleted_by = app.data_scope_user_id())));


--
-- Name: sys_employee p_data_scope_ceiling; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY p_data_scope_ceiling ON public.sys_employee AS RESTRICTIVE TO walnut_app USING ((app.data_scope_allow_all() OR (user_id = app.data_scope_user_id()) OR (dept_id = ANY (app.data_scope_dept_ids())))) WITH CHECK ((app.data_scope_allow_all() OR (dept_id = ANY (app.data_scope_dept_ids())) OR ((user_id = app.data_scope_user_id()) AND (NOT (dept_id IS DISTINCT FROM app.data_scope_user_dept_id())))));


--
-- Name: sys_log_auth p_data_scope_ceiling; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY p_data_scope_ceiling ON public.sys_log_auth AS RESTRICTIVE TO walnut_app USING ((app.data_scope_allow_all() OR (user_id = app.data_scope_user_id()))) WITH CHECK ((app.data_scope_allow_all() OR (user_id = app.data_scope_user_id())));


--
-- Name: sys_log_operate p_data_scope_ceiling; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY p_data_scope_ceiling ON public.sys_log_operate AS RESTRICTIVE TO walnut_app USING ((app.data_scope_allow_all() OR (user_id = app.data_scope_user_id()))) WITH CHECK ((app.data_scope_allow_all() OR (user_id = app.data_scope_user_id())));


--
-- Name: sys_user p_data_scope_ceiling; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY p_data_scope_ceiling ON public.sys_user AS RESTRICTIVE TO walnut_app USING ((app.data_scope_allow_all() OR (id = app.data_scope_user_id()) OR (dept_id = ANY (app.data_scope_dept_ids())))) WITH CHECK ((app.data_scope_allow_all() OR (dept_id = ANY (app.data_scope_dept_ids())) OR ((id = app.data_scope_user_id()) AND (NOT (dept_id IS DISTINCT FROM app.data_scope_user_dept_id())))));


--
-- Name: sys_deleted; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.sys_deleted ENABLE ROW LEVEL SECURITY;

--
-- Name: sys_employee; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.sys_employee ENABLE ROW LEVEL SECURITY;

--
-- Name: sys_log_auth; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.sys_log_auth ENABLE ROW LEVEL SECURITY;

--
-- Name: sys_log_operate; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.sys_log_operate ENABLE ROW LEVEL SECURITY;

--
-- Name: sys_user; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.sys_user ENABLE ROW LEVEL SECURITY;

--
-- Name: SCHEMA app; Type: ACL; Schema: -; Owner: -
--

GRANT USAGE ON SCHEMA app TO walnut_app;


--
-- Name: SCHEMA public; Type: ACL; Schema: -; Owner: -
--

GRANT USAGE ON SCHEMA public TO walnut_app;


--
-- Name: FUNCTION data_scope_allow_all(); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.data_scope_allow_all() FROM PUBLIC;
GRANT ALL ON FUNCTION app.data_scope_allow_all() TO walnut_app;


--
-- Name: FUNCTION data_scope_dept_ids(); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.data_scope_dept_ids() FROM PUBLIC;
GRANT ALL ON FUNCTION app.data_scope_dept_ids() TO walnut_app;


--
-- Name: FUNCTION data_scope_mode(); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.data_scope_mode() FROM PUBLIC;
GRANT ALL ON FUNCTION app.data_scope_mode() TO walnut_app;


--
-- Name: FUNCTION data_scope_user_dept_id(); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.data_scope_user_dept_id() FROM PUBLIC;
GRANT ALL ON FUNCTION app.data_scope_user_dept_id() TO walnut_app;


--
-- Name: FUNCTION data_scope_user_id(); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.data_scope_user_id() FROM PUBLIC;
GRANT ALL ON FUNCTION app.data_scope_user_id() TO walnut_app;


--
-- Name: TABLE app_demo; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.app_demo TO walnut_app;


--
-- Name: TABLE app_error; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.app_error TO walnut_app;


--
-- Name: TABLE app_key; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.app_key TO walnut_app;


--
-- Name: TABLE app_monitor_user; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.app_monitor_user TO walnut_app;


--
-- Name: TABLE app_setting; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.app_setting TO walnut_app;


--
-- Name: TABLE auth_client_policy; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.auth_client_policy TO walnut_app;


--
-- Name: TABLE auth_device_key; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.auth_device_key TO walnut_app;


--
-- Name: TABLE auth_refresh_token; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.auth_refresh_token TO walnut_app;


--
-- Name: SEQUENCE migrations_id_seq; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,USAGE ON SEQUENCE public.migrations_id_seq TO walnut_app;


--
-- Name: TABLE shared_area; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.shared_area TO walnut_app;


--
-- Name: TABLE sys_deleted; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.sys_deleted TO walnut_app;


--
-- Name: TABLE sys_dept; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.sys_dept TO walnut_app;


--
-- Name: TABLE sys_device; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.sys_device TO walnut_app;


--
-- Name: TABLE sys_dict_data; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.sys_dict_data TO walnut_app;


--
-- Name: TABLE sys_dict_type; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.sys_dict_type TO walnut_app;


--
-- Name: TABLE sys_employee; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.sys_employee TO walnut_app;


--
-- Name: TABLE sys_lang; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.sys_lang TO walnut_app;


--
-- Name: TABLE sys_locale; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.sys_locale TO walnut_app;


--
-- Name: TABLE sys_log_auth; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.sys_log_auth TO walnut_app;


--
-- Name: TABLE sys_log_operate; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.sys_log_operate TO walnut_app;


--
-- Name: TABLE sys_menu; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.sys_menu TO walnut_app;


--
-- Name: TABLE sys_policy_mode; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.sys_policy_mode TO walnut_app;


--
-- Name: TABLE sys_policy_revision; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.sys_policy_revision TO walnut_app;


--
-- Name: TABLE sys_policy_value; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.sys_policy_value TO walnut_app;


--
-- Name: TABLE sys_post; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.sys_post TO walnut_app;


--
-- Name: TABLE sys_role; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.sys_role TO walnut_app;


--
-- Name: TABLE sys_role_dept; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.sys_role_dept TO walnut_app;


--
-- Name: TABLE sys_role_menu; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.sys_role_menu TO walnut_app;


--
-- Name: TABLE sys_user; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.sys_user TO walnut_app;


--
-- Name: TABLE sys_user_device; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.sys_user_device TO walnut_app;


--
-- Name: TABLE sys_user_identity; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.sys_user_identity TO walnut_app;


--
-- Name: TABLE sys_user_lock; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.sys_user_lock TO walnut_app;


--
-- Name: TABLE sys_user_mfa; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.sys_user_mfa TO walnut_app;


--
-- Name: TABLE sys_user_oauth; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.sys_user_oauth TO walnut_app;


--
-- Name: TABLE sys_user_preference; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.sys_user_preference TO walnut_app;


--
-- Name: TABLE sys_user_role; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.sys_user_role TO walnut_app;


--
-- Name: TABLE sys_user_wechat; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.sys_user_wechat TO walnut_app;


--
-- Name: DEFAULT PRIVILEGES FOR SEQUENCES; Type: DEFAULT ACL; Schema: public; Owner: -
--

ALTER DEFAULT PRIVILEGES FOR ROLE walnut IN SCHEMA public GRANT SELECT,USAGE ON SEQUENCES TO walnut_app;


--
-- Name: DEFAULT PRIVILEGES FOR TABLES; Type: DEFAULT ACL; Schema: public; Owner: -
--

ALTER DEFAULT PRIVILEGES FOR ROLE walnut IN SCHEMA public GRANT SELECT,INSERT,DELETE,UPDATE ON TABLES TO walnut_app;


--
-- PostgreSQL database dump complete
--


