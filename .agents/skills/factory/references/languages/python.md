# Modern Python (3.12+) Craftsmanship & Idioms

Disclosed language pack for `slice-builder` and `standards-reviewer` when operating in a Python repository (`pyproject.toml` / `requirements.txt`).

## 1. Strict Type Safety & Static Analysis (`mypy --strict` / `pyright` + `ruff`)

- **Complete Type Annotations**: Every function, method, and class attribute MUST carry explicit type annotations using modern Python 3.12+ syntax (`list[OrderItem]`, `dict[str, int]`, `int | str | None`, PEP 695 `type` aliases, and `[T]` generic syntax).
- **Ban `Any` and Untyped Containers**: You MUST NOT use `typing.Any`, bare `dict`, or bare `list`. Model structured payloads with `@dataclass(frozen=True, slots=True)`, `TypedDict`, or `pydantic.BaseModel`.
- **Structural Subtyping (`Protocol`)**: Use `typing.Protocol` at architectural seams (DIP & ISP) so callers depend on narrow behavioral contracts rather than concrete implementations.
- **Zero Suppression Comments**: You MUST NEVER silence type checkers or linters with `# type: ignore` or `# noqa` to force a passing check. Resolve the underlying type or nullability mismatch.

## 2. Immutability & Modern Encapsulation

- **Frozen Dataclasses for DTOs & Value Objects**: You MUST declare all DTOs, Value Objects, Commands, Queries, and Domain Events as `@dataclass(frozen=True, slots=True, kw_only=True)`:

```python
from dataclasses import dataclass
from decimal import Decimal


@dataclass(frozen=True, slots=True, kw_only=True)
class OrderPlaced:
    order_id: str
    customer_id: str
    total: Decimal
```

- **Ban Boilerplate Getters & Setters**: You MUST NOT write `get_x()` or `set_x()` methods. Access attributes directly, and use `@property` and `@<attr>.setter` hooks when encapsulating validation or computed attributes:

```python
from typing import final


@final
class CustomerAccount:
    def __init__(self, *, name: str, email: str) -> None:
        self.name: Final[str] = name
        self.email = email

    @property
    def email(self) -> str:
        return self._email

    @email.setter
    def email(self, value: str) -> None:
        normalized = value.strip().lower()
        if "@" not in normalized:
            raise ValueError(f"Invalid email address: {value}")
        self._email = normalized
```

- **No Mutable Default Arguments**: Never use mutable defaults (`def add(items: list[str] = [])`); use `None` or `field(default_factory=list)`.

## 3. Composition, Finality & Dependency Injection

- **`@final` Concrete Classes**: Decorate concrete domain and service classes with `@typing.final` by default. Favor composition and injected `Protocol` collaborators over inheritance hierarchies.
- **Zero Singletons**: You MUST NEVER implement Singletons (`__new__` overrides, `@lru_cache` global state holders, or module-level mutable instances). Pass all dependencies explicitly via `__init__` or function arguments.
- **Keyword-Only Parameters & No Boolean Flags**: Enforce keyword-only arguments (`*`) on functions accepting more than two parameters. Never accept boolean flag arguments that switch a function's behavior; split into two focused functions.

## 4. Control Flow & Domain States

- **`StrEnum` / `IntEnum` over Magic Literals**: Replace raw string states and magic numbers with `enum.StrEnum` or `enum.IntEnum`.
- **Exhaustive `match` Statements**: Use `match` / `case` structural pattern matching with `typing.assert_never(state)` in the wildcard branch to guarantee compile-time exhaustiveness across Enum and Union variants.
- **Guard Clauses**: Validate preconditions at the top of each function with early `return` or `raise` statements.
