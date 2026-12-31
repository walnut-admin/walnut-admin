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
-- Data for Name: auth_client_policy; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.auth_client_policy VALUES ('384fd4ae-0e24-4694-816a-ad8859fb2569', 'miniapp', NULL, NULL, NULL, 'replace', NULL, NULL, NULL, NULL, NULL, NULL, true, '2026-12-31 00:15:29.681447+00', '2026-12-31 00:15:29.820428+00', 1, 'app', NULL, NULL);
INSERT INTO public.auth_client_policy VALUES ('f26daf85-82a3-458d-8b4c-e06d3fd606be', 'admin-web', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, true, '2026-12-31 00:15:29.681447+00', '2026-12-31 00:15:29.681447+00', 1, 'admin', NULL, NULL);
INSERT INTO public.auth_client_policy VALUES ('078957b5-fe0e-499f-93bc-83419b39b9da', 'admin-desktop', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, true, '2026-12-31 00:15:29.681447+00', '2026-12-31 00:15:29.681447+00', 1, 'admin', NULL, NULL);
INSERT INTO public.auth_client_policy VALUES ('2da30347-808f-45a4-8024-009bd0593471', 'mobile-app', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, true, '2026-12-31 00:15:29.681447+00', '2026-12-31 00:15:29.681447+00', 1, 'app', NULL, NULL);
INSERT INTO public.auth_client_policy VALUES ('ea20d642-b7b0-41b4-bba9-2fb3f7a0ba16', 'miniapp', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, true, '2026-12-31 00:15:29.938789+00', '2026-12-31 00:15:29.959966+00', 1, 'admin', NULL, NULL);
INSERT INTO public.auth_client_policy VALUES ('900afbd8-783c-4e21-8de1-31e7fe9642d3', 'mobile-app', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, true, '2026-12-31 00:15:29.938789+00', '2026-12-31 00:15:29.959966+00', 1, 'admin', NULL, NULL);
INSERT INTO public.auth_client_policy VALUES ('85f910f5-882d-4c35-8b87-f2ae02953424', 'admin-web', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, true, '2026-12-31 00:15:29.988911+00', '2026-12-31 00:15:30.001493+00', 1, 'app', NULL, NULL);
INSERT INTO public.auth_client_policy VALUES ('786ff4d9-49c1-47d1-a56d-a8bcf25c74f7', 'admin-desktop', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, true, '2026-12-31 00:15:29.988911+00', '2026-12-31 00:15:30.001493+00', 1, 'app', NULL, NULL);


--
-- PostgreSQL database dump complete
--



