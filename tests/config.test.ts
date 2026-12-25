import { describe, expect, test } from "bun:test";
import { loadConfig } from "../src/config.ts";

describe("configuration", () => {
  test("defaults to pzz-link branding and new PZZ_LINK_* settings", () => {
    const config = loadConfig({});
    expect(config.siteName).toBe("pzz-link");
    expect(config.dbPath.endsWith("/data/faved.db")).toBe(true);
    expect(config.uiPort).toBe(8080);
    expect(config.mcpEnabled).toBe(true);
    expect(config.mcpPort).toBe(8090);
    expect(config.mcpPublicEnabled).toBe(false);
    expect(config.mcpPublicHost).toBe("127.0.0.1");
    expect(config.mcpPublicPort).toBe(8091);
    expect(config.writeEnabled).toBe(false);
    expect(config.allowLocalPaths).toBe(false);
    expect(config.mcpToken).toBe("");
  });

  test("reads PZZ_LINK_* variables and gives them precedence over legacy aliases", () => {
    const config = loadConfig({
      PZZ_LINK_DB_PATH: "/srv/links/faved.db",
      PZZ_LINK_IMAGE_DIR: "/srv/links/img",
      PZZ_LINK_MCP_ENABLED: "yes",
      PZZ_LINK_MCP_HOST: "0.0.0.0",
      PZZ_LINK_MCP_PORT: "9000",
      PZZ_LINK_MCP_TOKEN: "new-token",
      PZZ_LINK_MCP_PUBLIC_ENABLED: "1",
      PZZ_LINK_MCP_PUBLIC_HOST: "0.0.0.0",
      PZZ_LINK_MCP_PUBLIC_PORT: "9001",
      PZZ_LINK_MCP_ENABLE_WRITE: "true",
      PZZ_LINK_MCP_ALLOW_LOCAL_PATHS: "1",
      PZZ_LINK_MCP_TIMEOUT: "30",
      PZZ_LINK_IMAGE_MAX_BYTES: "4096",
      PZZ_LINK_PAGE_MAX_BYTES: "8192",
      SITE_NAME: "My Links",
      SITE_URL: "https://links.example.com",
      // Legacy names must lose when both are present.
      FAVED_DB_PATH: "/legacy/faved.db",
      FAVED_MCP_TOKEN: "legacy-token",
      FAVED_MCP_PORT: "8090",
    });
    expect(config).toMatchObject({
      dbPath: "/srv/links/faved.db",
      imageDir: "/srv/links/img",
      mcpEnabled: true,
      mcpHost: "0.0.0.0",
      mcpPort: 9000,
      mcpToken: "new-token",
      mcpPublicEnabled: true,
      mcpPublicHost: "0.0.0.0",
      mcpPublicPort: 9001,
      writeEnabled: true,
      allowLocalPaths: true,
      timeoutMs: 30000,
      maxImageBytes: 4096,
      maxPageBytes: 8192,
      siteName: "My Links",
      siteUrl: "https://links.example.com",
    });
  });

  test("keeps legacy FAVED_* variables as read-only fallbacks for migrating deployments", () => {
    const config = loadConfig({
      FAVED_DB_PATH: "/legacy/faved.db",
      FAVED_MCP_PORT: "8091",
      FAVED_MCP_TOKEN: "legacy-token",
      FAVED_MCP_ENABLE_WRITE: "true",
      FAVED_MCP_ALLOW_LOCAL_PATHS: "true",
      FAVED_MCP_TIMEOUT: "20",
    });
    expect(config).toMatchObject({
      dbPath: "/legacy/faved.db",
      mcpPort: 8091,
      mcpToken: "legacy-token",
      writeEnabled: true,
      allowLocalPaths: true,
      timeoutMs: 20000,
      siteName: "pzz-link",
    });
  });

  test("rejects malformed booleans, integers and ports", () => {
    expect(() => loadConfig({ PZZ_LINK_MCP_ENABLE_WRITE: "maybe" })).toThrow(/boolean/);
    expect(() => loadConfig({ PZZ_LINK_MCP_TIMEOUT: "0" })).toThrow(/between 1 and 120/);
    expect(() => loadConfig({ UI_PORT: "70000" })).toThrow(/between 0 and 65535/);
    expect(() => loadConfig({ PZZ_LINK_MCP_PORT: "abc" })).toThrow(/integer/);
    expect(() => loadConfig({ PZZ_LINK_MCP_ENABLED: "maybe" })).toThrow(/boolean/);
    expect(() => loadConfig({ PZZ_LINK_MCP_PUBLIC_ENABLED: "maybe" })).toThrow(/boolean/);
    expect(() => loadConfig({ PZZ_LINK_MCP_PUBLIC_PORT: "70000" })).toThrow(/between 0 and 65535/);
  });

  test("rejects private and public MCP listeners on the same port", () => {
    expect(() =>
      loadConfig({
        PZZ_LINK_MCP_ENABLED: "true",
        PZZ_LINK_MCP_PORT: "9000",
        PZZ_LINK_MCP_PUBLIC_ENABLED: "true",
        PZZ_LINK_MCP_PUBLIC_PORT: "9000",
      }),
    ).toThrow(/must differ/);
    // Disabling either listener removes the collision.
    const privateOff = loadConfig({
      PZZ_LINK_MCP_ENABLED: "false",
      PZZ_LINK_MCP_PORT: "9000",
      PZZ_LINK_MCP_PUBLIC_ENABLED: "true",
      PZZ_LINK_MCP_PUBLIC_PORT: "9000",
    });
    expect(privateOff.mcpEnabled).toBe(false);
    expect(privateOff.mcpPublicEnabled).toBe(true);
    const publicOff = loadConfig({
      PZZ_LINK_MCP_ENABLED: "true",
      PZZ_LINK_MCP_PORT: "9000",
      PZZ_LINK_MCP_PUBLIC_ENABLED: "false",
      PZZ_LINK_MCP_PUBLIC_PORT: "9000",
    });
    expect(publicOff.mcpPublicEnabled).toBe(false);
  });
});
