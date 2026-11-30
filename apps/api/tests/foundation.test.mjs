import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const read = (relative) => readFileSync(new URL(relative, import.meta.url), "utf8");

test("API health route is defined", () => {
  assert.match(read("../src/health/health.controller.ts"), /@Controller\("health"\)/);
});

test("application root wires Prisma, health, registration, authorization and the error filter", () => {
  const source = read("../src/module.ts");

  assert.match(
    source,
    /imports:\s*\[\s*PrismaModule,\s*HealthModule,\s*AuthModule,\s*AuthorizationModule,\s*AiModule,\s*PaymentModule,\s*\]/,
  );
  // Phase 4.2.5: the protected profile and audit controllers live in their own
  // module, so a new protected surface is registered in one place.
  assert.match(
    source,
    /import \{ AuthorizationModule \} from "\.\/authorization\/authorization\.module"/,
  );
  // Phase 4.3: the authenticated AI Tutor chat route lives in its own module,
  // which owns the gateway and the chat application service.
  assert.match(source, /import \{ AiModule \} from "\.\/ai\/ai\.module"/);
  assert.match(source, /import \{ PaymentModule \} from "\.\/payment\/payment\.module"/);
  assert.match(source, /provide: APP_FILTER, useClass: ApiErrorFilter/);
  // Phase 4.2.3: every unsafe request passes the Origin allowlist and, when it is
  // cookie-authenticated, the CSRF double submit.
  assert.match(source, /provide: APP_GUARD, useClass: CsrfOriginGuard/);
  assert.match(source, /apply\(RequestContextMiddleware\)\.forRoutes\("\*"\)/);
});

test("authentication controller exposes the Phase 4.2.3 routes", () => {
  const source = read("../src/auth/auth.controller.ts");

  assert.match(source, /@Controller\("auth"\)/);

  for (const route of ["login", "refresh", "logout", "logout-all"]) {
    assert.match(source, new RegExp(`@Post\\("${route}"\\)`));
  }

  assert.match(source, /@Get\("me"\)/);

  // /me, /logout and /logout-all require a verified session.
  for (const handler of ["me", "signOut", "signOutEverywhere"]) {
    assert.match(source, new RegExp(`${handler}\\(`));
  }

  assert.equal(
    (source.match(/@UseGuards\(AccessTokenGuard\)/g) ?? []).length,
    3,
  );
});

test("browser authentication never puts tokens in a response body", () => {
  const controller = read("../src/auth/auth.controller.ts");

  // Web sessions are cookie-only; `tokens` exists for MOBILE responses and is
  // produced by the services, never by the controller.
  assert.doesNotMatch(controller, /localStorage|sessionStorage|document\.cookie/);
  assert.doesNotMatch(controller, /refreshToken:/);

  const login = read("../src/auth/login.service.ts");

  // Tokens are only attached to the body for MOBILE clients.
  assert.match(login, /clientType === "MOBILE"/);
});

test("the auth guard resolves roles from the database, not from a token", () => {
  const guard = read("../src/auth/access-token.guard.ts");

  assert.match(guard, /session\.user\.roles/);
  assert.doesNotMatch(guard, /claims\.roles/);
  // The session row is always consulted, so revocation is immediate.
  assert.match(guard, /loadSessionForAuthentication/);
});

test("registration controller exposes the three role-scoped routes", () => {
  const source = read("../src/auth/registration.controller.ts");

  assert.match(source, /@Controller\("auth\/register"\)/);

  for (const role of ["student", "teacher", "parent"]) {
    assert.match(source, new RegExp(`@Post\\("${role}"\\)`));
  }

  // The role is bound to the route: no handler may accept one from the body.
  assert.doesNotMatch(source, /body\.role/);
});

/**
 * Lists every TypeScript source file under `src`.
 */
function sourceFiles() {
  const root = fileURLToPath(new URL("../src", import.meta.url));

  return readdirSync(root, { recursive: true })
    .filter((entry) => entry.endsWith(".ts"))
    .map((entry) => resolve(root, entry));
}

/**
 * Extracts the parameter text of every `constructor(...)` declaration.
 *
 * A hand-written scan instead of a parser: the only structure needed is a
 * balanced parenthesis walk, and it keeps this test dependency-free.
 */
function constructorParameterLists(source) {
  const lists = [];
  const marker = "constructor(";
  let index = source.indexOf(marker);

  while (index !== -1) {
    const start = index + marker.length;
    let cursor = start;
    let depth = 1;

    while (cursor < source.length && depth > 0) {
      const character = source[cursor];

      if (character === "(") {
        depth += 1;
      } else if (character === ")") {
        depth -= 1;
      }

      cursor += 1;
    }

    lists.push(source.slice(start, cursor - 1));
    index = source.indexOf(marker, cursor);
  }

  return lists;
}

/**
 * Splits a parameter list on top-level commas, so `@Inject(A) x: A` stays whole
 * and a nested call such as `@Inject(getToken(B)) y: B` does not split early.
 */
function splitParameters(parameters) {
  const parts = [];
  let current = "";
  let depth = 0;

  for (const character of parameters) {
    if ("([{".includes(character)) {
      depth += 1;
    } else if (")]}".includes(character)) {
      depth -= 1;
    }

    if (character === "," && depth === 0) {
      parts.push(current);
      current = "";
      continue;
    }

    current += character;
  }

  parts.push(current);

  return parts.map((part) => part.trim()).filter((part) => part.length > 0);
}

/**
 * Guards the runtime, not the style.
 *
 * Nest resolves a dependency by the type of a constructor parameter, which it
 * reads from the `design:paramtypes` metadata emitted by `tsc`. `tsx` (the dev
 * and test runner) transpiles with esbuild, which emits no decorator metadata,
 * so an implicitly injected parameter becomes `undefined` and the endpoint fails
 * at request time - while `pnpm build` stays green. Every injected parameter
 * therefore needs an explicit `@Inject()` token.
 */
test("every injected dependency declares an explicit token", () => {
  const root = fileURLToPath(new URL("../src", import.meta.url));
  const files = sourceFiles();
  const violations = [];

  assert.ok(files.length > 0, "no source files were scanned");

  for (const file of files) {
    const source = readFileSync(file, "utf8");

    // Only classes Nest instantiates take part in dependency injection.
    if (!/@(Injectable|Controller)\(/.test(source)) {
      continue;
    }

    for (const parameters of constructorParameterLists(source)) {
      for (const parameter of splitParameters(parameters)) {
        if (!parameter.includes("@Inject(")) {
          violations.push(`${relative(root, file).replaceAll("\\", "/")}: ${parameter}`);
        }
      }
    }
  }

  assert.deepEqual(
    violations,
    [],
    "every constructor parameter of a provider or controller needs an explicit @Inject() token",
  );
});

