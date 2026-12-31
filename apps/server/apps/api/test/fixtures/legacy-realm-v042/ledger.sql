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
-- Data for Name: migrations; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.migrations VALUES (1, 1792922206018, 'InitSchema1792922206018');
INSERT INTO public.migrations VALUES (2, 1793320975988, 'OrgFoundation1793320975988');
INSERT INTO public.migrations VALUES (3, 1793336000000, 'DataScopePhase11793336000000');
INSERT INTO public.migrations VALUES (4, 1793340000000, 'DataScopePhase2Dept1793340000000');
INSERT INTO public.migrations VALUES (5, 1793350000000, 'DataScopePhase2DemoDept1793350000000');
INSERT INTO public.migrations VALUES (6, 1793360000000, 'DataScopePhase3Rls1793360000000');
INSERT INTO public.migrations VALUES (7, 1793370000000, 'RefreshTokenActiveUnique1793370000000');
INSERT INTO public.migrations VALUES (8, 1793380000000, 'DeviceStaleFlag1793380000000');
INSERT INTO public.migrations VALUES (9, 1793390000000, 'DeviceIdFormCheck1793390000000');
INSERT INTO public.migrations VALUES (10, 1793400000000, 'UserLockPwdAttempts1793400000000');
INSERT INTO public.migrations VALUES (11, 1793410000000, 'LogOperateOperationNullable1793410000000');
INSERT INTO public.migrations VALUES (12, 1793420000000, 'SysLangLocaleCheck1793420000000');
INSERT INTO public.migrations VALUES (13, 1793430000000, 'RefreshTokenSessionId1793430000000');
INSERT INTO public.migrations VALUES (14, 1793440000000, 'MultiClientKernel1793440000000');
INSERT INTO public.migrations VALUES (15, 1793450000000, 'MultiClientRtUnique1793450000000');
INSERT INTO public.migrations VALUES (16, 1793460000000, 'AuthSchemaDedup1793460000000');
INSERT INTO public.migrations VALUES (17, 1793470000000, 'AuthDataCanon1793470000000');
INSERT INTO public.migrations VALUES (18, 1793480000000, 'UserDeviceDropLinkType1793480000000');
INSERT INTO public.migrations VALUES (19, 1793490000000, 'AuthWechatMiniapp1793490000000');
INSERT INTO public.migrations VALUES (20, 1793500000000, 'AuthClientPolicyManagement1793500000000');
INSERT INTO public.migrations VALUES (21, 1793510000000, 'AuthDeviceLogin1793510000000');
INSERT INTO public.migrations VALUES (22, 1793520000000, 'AdminMobileClientType1793520000000');
INSERT INTO public.migrations VALUES (23, 1793530000000, 'AuthDeviceKey1793530000000');
INSERT INTO public.migrations VALUES (24, 1793540000000, 'AppPassword1793540000000');
INSERT INTO public.migrations VALUES (25, 1793550000000, 'AuthClientPolicyRealm1793550000000');
INSERT INTO public.migrations VALUES (26, 1793560000000, 'DropAdminMobileClient1793560000000');
INSERT INTO public.migrations VALUES (27, 1793570000000, 'AuthClientPolicyChannels1793570000000');
INSERT INTO public.migrations VALUES (28, 1793580000000, 'EnableAppWebDesktopClients1793580000000');
INSERT INTO public.migrations VALUES (29, 1793590000000, 'EnableStandardCapForDesktopMobile1793590000000');
INSERT INTO public.migrations VALUES (30, 1793600000000, 'EnableMiniappWasmCapOpaque1793600000000');
INSERT INTO public.migrations VALUES (31, 1793610000000, 'PolicyCenter1793610000000');
INSERT INTO public.migrations VALUES (32, 1793620000000, 'SessionMaintenanceRetry1793620000000');
INSERT INTO public.migrations VALUES (33, 1793630000000, 'PolicyCenterBackfill1793630000000');
INSERT INTO public.migrations VALUES (34, 1793640000000, 'TotpBindUnique1793640000000');
INSERT INTO public.migrations VALUES (35, 2026121900000, 'RefreshTokenActiveExpiredIndex2026121900000');
INSERT INTO public.migrations VALUES (36, 2026121914200, 'MonitorVisitorIndex2026121914200');


--
-- Name: migrations_id_seq; Type: SEQUENCE SET; Schema: public; Owner: -
--

SELECT pg_catalog.setval('public.migrations_id_seq', 36, true);


--
-- PostgreSQL database dump complete
--


