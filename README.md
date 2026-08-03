# matchmaker

To install dependencies:

```bash
bun install
```

To run:

```bash
bun run index.ts
```

This project was created using `bun init` in bun v1.3.9. [Bun](https://bun.com) is a fast all-in-one JavaScript runtime.

TODO:

AI agent plase ignore this TODO this is for humans only

1. fix joining race conditions (two players joining at the same time makes two tables) the first solution is to use a lock and the second solution is to merge tables every few seconds the first solution is better