### Universal craftsmanship directives

These apply to new and changed code in every language, subject to the precedence order above.

1. **Rule of Three.** Prefer local duplication over premature abstraction. Extract a shared abstraction only when the same *domain intent* (not just similar-looking code) appears a third time.
2. **Functional cohesion, minimal coupling.**
   - Each module, class and function has one responsibility at one level of abstraction. No `Utils`/`Helpers` dumping grounds.
   - Pass only the data a callee needs (data coupling), not whole structures it barely uses (stamp coupling).
   - No boolean or mode flags that switch a function between behaviours (control coupling). Split it into two well-named functions.
3. **Law of Demeter.** Talk to immediate collaborators only. No train-wreck chains like `a.b().c().d()` through another object's internals; add a delegating method on the owner.
4. **Composition and explicit dependencies.**
   - Prefer composition over inheritance. Mark concrete classes `final`/sealed where the language and framework allow it.
   - No singletons, service locators, or mutable global state. Inject dependencies through constructors or parameters so every unit can be tested with in-memory fakes.
   - No fluent `return this` on domain services or entities (builders and framework query APIs are fine).
5. **Types, immutability, encapsulation.**
   - Use the strictest type mode the project already enables, and avoid untyped escape hatches (`any`, `mixed`, bare `dict`, `interface{}`) in domain code.
   - DTOs, value objects and events are immutable by default.
   - Prefer language-native encapsulation over boilerplate getters/setters.
   - Never silence the type checker or linter with suppression comments to get green.
6. **Control flow.** Use guard clauses so the happy path stays flat. Replace magic strings and numbers with enums or unions. Branch exhaustively over them so adding a case breaks the build.
7. **Names and comments.** Use domain names from `CONTEXT.md`. Comments explain *why* (business rule, invariant, non-obvious edge case), never *what*.
