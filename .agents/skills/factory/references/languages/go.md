# Modern Go (1.22+) Craftsmanship & Idioms

Disclosed language pack for `slice-builder` and `standards-reviewer` when operating in a Go repository (`go.mod`).

## 1. Static Analysis & Type Safety (`go vet`, `staticcheck`, `golangci-lint`)

- **Strict Type Discipline**: You MUST NOT use `any` (`interface{}`) in domain models, DTOs, or service contracts. Use concrete structs, narrow interfaces, or generic type parameters with tight constraints.
- **Parse, Don't Validate**: Define distinct domain types (`type OrderID string`, `type Cents int64`) rather than passing raw `string` and `int` primitives across module boundaries (eliminating Primitive Obsession and parameter transposition bugs).
- **Zero Linter Suppressions**: Code MUST pass `go vet ./...` and configured linters cleanly without `//nolint` directives.

## 2. Encapsulation, Immutability & Law of Demeter

- **Immutable Value Semantics**: Pass DTOs, Domain Events, and small Value Objects **by value** (`OrderPlaced`, not `*OrderPlaced`) and copy slices defensively at boundaries so callers cannot mutate shared state.
- **Constructor Invariants & Idiomatic Accessors**: When a domain struct has invariants, keep its fields unexported, enforce validation inside `New<Type>(...) (Type, error)`, and expose read access via idiomatic Go getters (`customer.Email()`, without a `Get` prefix).
- **Law of Demeter**: Never chain through nested struct pointers (`order.Customer().Billing().Card().Last4()`). Define delegating methods on the owning receiver (`order.BillingCardLast4()`).

## 3. Composition, Consumer-Defined Interfaces & Dependency Injection

- **Accept Interfaces, Return Structs**: Define small, cohesive interfaces (1–3 methods, ISP & DIP) in the **consumer** package rather than exporting monolithic provider interfaces.
- **Composition over Inheritance**: Go has no inheritance; use struct fields for collaborator composition. Do not embed structs merely to reuse implementation details if doing so leaks internal methods onto the public interface.
- **Zero Global State or Singletons**: You MUST NEVER use package-level mutable variables, `sync.Once` global singletons, or side-effecting `init()` functions for domain dependencies. Wire dependencies explicitly in `main` or factory constructors (`NewCheckoutService(repo, clock)`).

## 4. Control Flow & Explicit Error Handling

- **Typed Constants & Exhaustive Switches**: Represent discrete domain states with typed constants (`type Status string`) and validate them at boundaries. Avoid `fallthrough` in `switch` statements.
- **Guard Clauses & Wrapped Errors**: Handle every error immediately with early-return guard clauses (`if err != nil { return fmt.Errorf("charge order %s: %w", id, err) }`) using `%w` so callers can inspect error causes via `errors.Is` and `errors.As`. Keep the happy path unindented at the left margin. Never `panic` in domain or application logic.
