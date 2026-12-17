---
name: tapcheck-flows
description: >
  Turn a journey described in plain English ("sign in as customer, add a fern to the cart, check the total is
  €12.50") into a tapcheck flow, run it until it passes, and keep the English as the flow's steps. Use when the user
  says "write a test for …", "add a flow that …", "check this journey on every run", lists steps for tapcheck to
  follow, or asks to turn a manual test script into an automated one. The project needs a tapcheck.yml
  (tapcheck-setup writes one). For checking a release note item by item use tapcheck-verify; for an audit,
  tapcheck-run.
---

# Write a flow from plain English

The user describes a journey in their words; you write the flow that does it, with their words kept as its `steps`.
Each line becomes one `t.step` named with that line, so every finding in the report reads as the line it checks, and
tapcheck fails a line the flow never ran. The English is the source of truth: when the app changes on purpose, a
broken step is rewritten from its line (tapcheck-fix does that), not the other way round.

`TAPCHECK` below stands for `<this skill's base directory>/../../bin/tapcheck`; run it from the folder that holds
`tapcheck.yml`. (No `bin/tapcheck` there: `npx @ashishjain15491/tapcheck@<version>` from npm; see `tapcheck-setup`.)

## Hard rules

1. **Use the app's test environment** (`tapcheck.yml`'s `baseUrl`), never production unless the user says so in so
   many words. A flow may change data (add to a cart, place an order on a test card), so it belongs with `app.reset`.
   A flow that changes something a second run would repeat (an order, an email) says `rerun: false`.
2. **Never ask for a password, a code or a key in chat**, and never read `.env`. "Sign in as customer" is the side:
   the flow's `side: 'customer'`, whose `login:` in `tapcheck.yml` signs in. No such side: say what `tapcheck-setup`
   would add, and stop.
3. **Keep the user's lines as they wrote them.** Split a line that does two things only with their agreement; never
   reword one to make it pass.
4. **A check needs an expected value.** "Check the total" with no number is a question: ask what it should be, or
   check what can be checked (the total equals the lines) and say so.
5. **The flow checks the app, not the code.** Read the value off the screen; don't make a step pass by loosening it.

## Steps

### 1. Get the lines

Write the journey out as numbered lines, one action or one check each, in the user's words, and show them:

```
1. Open the shop
2. Add a fern to the cart
3. The cart total is €12.50
```

Ask about any line you can't turn into an action or a check (which fern? from which page?). Pick the side the journey
runs on and a short name.

### 2. Write the flow

One file under the folder `tapcheck.yml`'s `flows:` matches (add `tapcheck/flows/*.ts` to `flows:` once if there is
none, and say so). `.mts` in a project whose `package.json` says `"type": "commonjs"`.

```ts
// tapcheck/flows/buy-a-fern.ts
import type { Flow } from 'tapcheck';

const money = (s: string) => Math.round(Number(s.replace(/[^0-9.-]/g, '')) * 100);

export default {
    name: 'Buy a fern',
    side: 'customer',
    steps: ['Open the shop', 'Add a fern to the cart', 'The cart total is €12.50'],
    run: async (t) => {
        const page = await t.goto('/');
        if (!await t.step('Open the shop', async () => { t.expect(await page.getByRole('heading', { name: 'Plants' }).isVisible(), 'the shop heading is not shown'); })) return;
        // Empty the cart however the flow ends, so the next run starts the same.
        t.cleanup(async () => { const p = await t.goto('/cart'); while (await p.getByRole('button', { name: 'Remove' }).count()) await p.getByRole('button', { name: 'Remove' }).first().click(); });
        if (!await t.step('Add a fern to the cart', async () => {
            await page.getByRole('link', { name: 'Fern' }).click();
            await page.getByRole('button', { name: 'Add to cart' }).click();
            t.expect(await page.getByRole('status').filter({ hasText: 'Added' }).isVisible(), 'no "Added" message after Add to cart');
        })) return;
        await t.step('The cart total is €12.50', async () => {
            const p = await t.goto('/cart');
            const total = money(await p.locator('#cart-total').innerText());
            t.expect(total === 1250, `the total is ${total / 100}, not 12.50`);
        });
    },
} satisfies Flow;
```

- `t.step(line, fn)`: one per line, named with the line exactly, in the order of `steps`. It passes, fails by
  throwing (`t.expect(cond, msg)`), or warns by returning `{ warn: '…' }`. Return after a failed step that the next
  ones depend on; tapcheck then reports those lines as not reached.
- A line about how something looks ("the cart looks right on a phone") is `t.jev(label)` inside its step, which
  asks Jev about the page; a line with a number or a label is read off the page, which needs no Jev.
- Find selectors by reading the app's templates or components; prefer roles and labels to class names.
- Every change a later run would trip over gets a `t.cleanup` before the change, as above.

The rest of the flow API is at the top of `src/flow.ts` in the tapcheck folder.

### 3. Run it until it passes

```bash
MARK=1 ONLY=flow-buy-a-fern TAPCHECK        # the part name is flow-<name>, lowercased, spaces as dashes
```

A step that fails because the flow is wrong (a selector that matches nothing, a page that needed a click first) is
the flow's bug: fix it and run again. A step that fails because the app doesn't do what the line says is a finding:
stop and tell the user, with the screenshot, rather than changing the line or the check. "never run" means a line
has no `t.step` of the same name: fix the name.

### 4. Report

Say which lines pass, the file you wrote, the command that runs it, and anything you asked about or left as a
question. The flow now runs with every `TAPCHECK` run (and in CI); `ONLY=flow-<name>` runs it alone.

## When a saved flow breaks

A step that fails on a later run either found a bug, or the app changed on purpose (a button renamed, a field
moved). `tapcheck-fix` tells them apart: for an intended change it rewrites that step's code from its line, shows the
diff, and keeps it only on the user's yes. The line itself changes only when the user says the journey changed.
