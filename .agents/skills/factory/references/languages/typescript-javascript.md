# Modern TypeScript & JavaScript Craftsmanship & Idioms

Disclosed language pack for `slice-builder` and `standards-reviewer` when operating in a TypeScript or JavaScript repository (`package.json` / `tsconfig.json`).

## 1. Strict Type Safety & Static Analysis (`tsc --noEmit` with `"strict": true`)

- **No `any` Escape Hatch**: You MUST NOT use `any`. Use `unknown` at untrusted external boundaries (JSON parsing, network I/O, CLI args) and narrow via type predicates (`value is T`) or schema parsers.
- **Explicit Seam Signatures**: You MUST declare explicit parameter and return types on all exported functions, public methods, and module interfaces.
- **Algebraic Types & Discriminated Unions**: Model domain states and fallible operations using **Discriminated Unions** (e.g., `type CheckoutResult = { readonly status: 'paid'; readonly receiptId: string } | { readonly status: 'declined'; readonly reason: DeclineReason }`) and intersection types rather than optional boolean/nullable fields that allow invalid state combinations.
- **Zero Suppression Directives**: You MUST NEVER silence the compiler or linter with `@ts-ignore`, `@ts-expect-error` (except inside negative type tests), `as any`, or `eslint-disable`. Fix the underlying type contract.

## 2. Immutability & Modern Encapsulation

- **Immutable DTOs & Events**: Mark all properties on DTOs, Value Objects, Domain Events, and configuration objects as `readonly` (and use `ReadonlyArray<T>` / `readonly T[]` or `as const` for collections and literals).
- **Ban Boilerplate Getters & Setters**: You MUST NOT write Java-style `getFoo()` / `setFoo()` methods. Expose `readonly` properties directly on data structures, or use native ES `get` / `set` accessors when encapsulating computed or validated class state:

```typescript
export class AccountEmail {
  #value!: string;

  constructor(rawEmail: string) {
    this.value = rawEmail;
  }

  get value(): string {
    return this.#value;
  }

  set value(candidate: string) {
    const normalized = candidate.trim().toLowerCase();
    if (!normalized.includes('@')) {
      throw new RangeError(`Invalid email address: ${candidate}`);
    }
    this.#value = normalized;
  }
}
```

## 3. Composition, Dependency Injection & Module Depth

- **Composition over Inheritance**: You MUST prefer pure functions, closures, or flat classes composed via narrow interfaces over `extends` class hierarchies.
- **Explicit Dependency Injection (Zero Singletons)**: You MUST NEVER instantiate stateful collaborators (databases, HTTP clients, clocks, random generators) as module-level Singletons or import them directly inside domain logic. Inject dependencies explicitly via function parameters or constructor options (`ports & adapters`) so seam tests pass lightweight in-memory fakes without `vi.mock` / `jest.mock` module-patching.
- **No Fluent Business Methods**: Do not return `this` for method chaining on business services; return immutable domain results.

## 4. Exhaustive Control Flow & Guard Clauses

- **String Literal Unions / Const Enums over Magic Values**: Replace magic numbers and raw strings with string literal union types (`type OrderRole = 'buyer' | 'seller' | 'auditor'`) or `as const` maps.
- **Exhaustiveness Checking**: When branching on a discriminated union or literal union, enforce compile-time exhaustiveness in the `default` branch:

```typescript
function assertNever(value: never): never {
  throw new Error(`Unhandled discriminated union member: ${JSON.stringify(value)}`);
}
```

- **Guard Clauses**: Handle invalid inputs, `null`/`undefined` checks, and early exits at the top of the function using guard clauses so the happy path remains unindented.
