# Modern PHP (8.4+) Craftsmanship & Idioms

Disclosed language pack for `slice-builder` and `standards-reviewer` when operating in a PHP repository (`composer.json`).

## 1. Strict Type Safety & Static Analysis (`PHPStan Level 9` / `Psalm`)

- **Strict Types Declaration**: You MUST include `declare(strict_types=1);` on the first line of every PHP file.
- **Expressive Native Types**: You MUST declare explicit parameter, property, and return types on every function and method using native **Union Types** (`int|string`), **Intersection Types** (`Countable&Iterator`), or **Disjunctive Normal Form (DNF) Types** (`(Stringable&Countable)|null`).
- **No `mixed` Escape Hatch**: You MUST NOT use the `mixed` type. Model dynamic payloads with typed DTOs, Value Objects, or generics.
- **PHPStan Level 9 Compliance**: Generated code MUST satisfy PHPStan at **Level 9** (maximum strictness). Whenever working with arrays, iterables, collections, or reflection/factories, provide explicit inline PHPDoc AST annotations (`@template T`, `@param list<OrderLine> $lines`, `@param array<non-empty-string, int> $counts`, `@param class-string<T> $className`, `@return T`).
- **Zero Suppression Tags**: You MUST NEVER bypass static analysis errors with `@phpstan-ignore`, `@phpstan-ignore-next-line`, or `@psalm-suppress`. Resolve every warning structurally through proper type narrowing, guard clauses, or interface contracts.

## 2. Modern Encapsulation (PHP 8.4 Asymmetric Visibility & Property Hooks)

- **Ban Boilerplate Getters & Setters**: You MUST NOT generate traditional `getX()` or `setX()` accessor methods.
- **Asymmetric Visibility**: You MUST use PHP 8.4 Asymmetric Visibility (`public private(set) string $email`, `public protected(set) int $version`) to grant public read access while restricting state mutation to the owning class.
- **Property Hooks**: When a property requires validation, normalization, upon-assignment transformation, or virtual/computed derivation, you MUST use PHP 8.4 **Property Hooks** (`get` and `set`):

```php
<?php

declare(strict_types=1);

namespace App\Domain\Customer;

use InvalidArgumentException;

final class CustomerAccount
{
    public private(set) string $email {
        set(string $value) {
            $normalized = strtolower(trim($value));
            if (!filter_var($normalized, FILTER_VALIDATE_EMAIL)) {
                throw new InvalidArgumentException("Invalid email: {$value}");
            }
            $this->email = $normalized;
        }
    }

    public string $displayLabel {
        get => sprintf('%s <%s>', $this->name, $this->email);
    }

    public function __construct(
        public readonly string $name,
        string $email,
    ) {
        $this->email = $email;
    }
}
```

## 3. Immutability by Default

- **`readonly` Classes & Constructor Property Promotion**: You MUST declare all Data Transfer Objects (DTOs), Value Objects, Commands, Queries, API Responses, and Domain Events as `final readonly class` combined with **Constructor Property Promotion**:

```php
<?php

declare(strict_types=1);

namespace App\Domain\Order;

final readonly class OrderPlaced
{
    /**
     * @param list<OrderLineDto> $lines
     */
    public function __construct(
        public OrderId $orderId,
        public CustomerId $customerId,
        public array $lines,
        public Money $total,
    ) {}
}
```

## 4. Composition, `final` by Default & Dependency Injection

- **`final` Concrete Classes**: You MUST declare all new concrete classes as `final` by default.
- **Composition over Inheritance**: You MUST NOT build deep `extends` hierarchies. Compose behavior by injecting narrow interfaces (ISP & DIP) into `final` classes.
- **Zero Singletons**: You MUST NEVER implement the Singleton pattern (`getInstance()`, `private static ?self $instance`) or static service locators. All dependencies MUST be injected explicitly via `__construct` (compatible with PSR-11 Dependency Injection containers).
- **No Fluent Business Methods**: You MUST NOT return `$this` for method chaining on domain entities or application services. Return explicit domain results or void.

## 5. Control Flow & Domain State Representation

- **Backed Enums over Magic Values**: You MUST replace magic numbers, raw string states, and class `const` state lists with **Backed Enums** (`enum PaymentStatus: string`), attaching domain transition behavior directly as methods on the Enum where cohesive.
- **`match` over `switch`**: You MUST use `match` expressions exclusively over `switch` statements for state/type branching (`match` uses strict `===` identity comparison, prevents fall-through bugs, and enforces exhaustive handling).
- **Functional Pipelines (PHP 8.5+)**: When targeting PHP 8.5/8.6+ runtimes, leverage the pipe operator (`|>`) and first-class callables for linear, side-effect-free data transformations.

## 6. PER-CS 2.0 / 3.0 Formatting Directives

- **Indentation & Line Length**: Use exactly **4 spaces** for indentation (tabs are forbidden). Keep lines under 120 characters (aim for 80–100).
- **Braces**: Place opening braces for classes, enums, interfaces, and methods on the **next line**. If a class or constructor body is completely empty (e.g., a promoted-property DTO), abbreviate it as `{}` on the **same line**, separated by a single space.
- **Modifier Keyword Order**: Declare class member modifiers in this exact sequence:
  1. Inheritance (`abstract` / `final`)
  2. Read Visibility (`public` / `protected` / `private`)
  3. Asymmetric Write Visibility (`private(set)` / `protected(set)`)
  4. Scope (`static`)
  5. Mutation (`readonly`)
  6. Type declaration
- **Trailing Commas**: You MUST append a trailing comma to the final item in all multi-line arrays, argument lists, parameter lists, and `match` arms. You MUST NOT use trailing commas in single-line lists.
- **Attributes**: Place every `#[Attribute]` on its own dedicated line immediately preceding the target declaration.
