// Tests never reach real DNS: every hostname resolves to a documentation-free public address unless a
// test passes its own resolver to fetchSource or swaps this one with setDefaultResolver.
import { setDefaultResolver } from "../../src/menu/ip-guard";

export const PUBLIC_TEST_IP = "93.184.215.14";
setDefaultResolver(async () => [PUBLIC_TEST_IP]);
