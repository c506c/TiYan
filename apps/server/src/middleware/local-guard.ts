import net from 'node:net';
import type { MiddlewareHandler } from 'hono';
import type { AppConfig } from '../config.js';

/**
 * 本地服务边界防护（默认绑定 127.0.0.1 时尤其关键）：
 * 1) Host 校验：拒绝非回环/非 IP 字面量的 Host，阻断 DNS rebinding（攻击者域名解析到 127.0.0.1）。
 * 2) Origin / Sec-Fetch-Site 校验：拒绝跨站写请求，阻断恶意网页对本地 API 的 CSRF（如悄悄新建
 *    主模型、触发批量生成、调用 /api/backup/restore 清空题库）。
 * 3) Content-Type 校验：拒绝 text/plain、application/x-www-form-urlencoded 这类可绕过预检的
 *    “简单请求”JSON 体（Hono 的 c.req.json() 不检查 Content-Type）。
 */

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function stripBrackets(hostname: string): string {
  return hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname;
}

/** 拆分 Host / host:port / [::1]:port，返回小写主机名（IPv6 去掉方括号）。 */
export function splitHostPort(raw: string): { hostname: string; port: string | null } {
  const value = raw.trim().toLowerCase();
  if (value.startsWith('[')) {
    const end = value.indexOf(']');
    if (end === -1) return { hostname: value, port: null };
    const rest = value.slice(end + 1);
    return {
      hostname: value.slice(1, end),
      port: rest.startsWith(':') ? rest.slice(1) : null,
    };
  }
  const first = value.indexOf(':');
  const last = value.lastIndexOf(':');
  if (first !== -1 && first === last) {
    return { hostname: value.slice(0, first), port: value.slice(first + 1) };
  }
  return { hostname: value, port: null };
}

export function isLoopbackHostname(hostname: string): boolean {
  const h = stripBrackets(hostname.trim().toLowerCase());
  if (h === 'localhost' || h === '::1') return true;
  return net.isIPv4(h) && h.startsWith('127.');
}

export function isLoopbackAddress(address: string): boolean {
  return isLoopbackHostname(address);
}

function isIpLiteral(hostname: string): boolean {
  return net.isIP(stripBrackets(hostname.toLowerCase())) !== 0;
}

function readListEnv(name: string): string[] {
  return (process.env[name] ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

export function createLocalGuard(config: AppConfig): MiddlewareHandler {
  const boundToLoopback = isLoopbackAddress(config.host);
  const extraOrigins = new Set(readListEnv('ALLOWED_ORIGINS').map((o) => o.replace(/\/+$/, '')));
  const extraHosts = new Set(readListEnv('ALLOWED_HOSTS').map((h) => h.toLowerCase()));

  return async (c, next) => {
    // 真实 HTTP 请求一定有 Host 头；进程内 app.request() 不一定带，此时退回 URL 的 host 部分
    let hostHeader = (c.req.header('host') ?? '').trim();
    if (!hostHeader) {
      try {
        hostHeader = new URL(c.req.url).host;
      } catch {
        hostHeader = '';
      }
    }

    // 1) Host 头校验
    let hostAllowed = false;
    if (hostHeader) {
      const { hostname } = splitHostPort(hostHeader);
      if (isLoopbackHostname(hostname)) {
        hostAllowed = true;
      } else if (!boundToLoopback && isIpLiteral(hostname)) {
        // 显式 HOST=0.0.0.0 / 局域网 IP 时，允许用 IP 访问（仍拒绝域名，防 rebinding）
        hostAllowed = true;
      } else if (extraHosts.has(hostname)) {
        hostAllowed = true;
      }
    }
    if (!hostAllowed) {
      return c.json({ error: 'Forbidden host' }, 403);
    }

    // 2) 写请求的来源校验
    if (!SAFE_METHODS.has(c.req.method.toUpperCase())) {
      const origin = c.req.header('origin');
      if (origin) {
        let originAllowed = false;
        try {
          const parsed = new URL(origin);
          if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
            const originHostname = stripBrackets(parsed.hostname.toLowerCase());
            if (isLoopbackHostname(originHostname)) {
              originAllowed = true; // 本机页面（含 Vite 5173 开发服务器）
            } else if (extraOrigins.has(origin.replace(/\/+$/, ''))) {
              originAllowed = true;
            } else if (parsed.host.toLowerCase() === hostHeader.toLowerCase()) {
              originAllowed = true; // 显式局域网模式下的同源请求
            }
          }
        } catch {
          originAllowed = false;
        }
        if (!originAllowed) {
          return c.json({ error: 'Forbidden origin' }, 403);
        }
      }

      const fetchSite = (c.req.header('sec-fetch-site') ?? '').toLowerCase();
      if (fetchSite === 'cross-site') {
        return c.json({ error: 'Forbidden cross-site request' }, 403);
      }

      // 3) 拒绝可免预检的“简单请求”内容类型，JSON 接口只接受 application/json
      const contentType = (c.req.header('content-type') ?? '').toLowerCase();
      if (
        contentType.startsWith('text/plain') ||
        contentType.startsWith('application/x-www-form-urlencoded')
      ) {
        return c.json({ error: 'Unsupported content type' }, 415);
      }
    }

    await next();
  };
}
