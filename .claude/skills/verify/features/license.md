# License

AI features need TaskChute Plus Pro. Without it, a person on a computer is told so where they reach for AI. With a license code they turn Pro on in the settings, and see there which devices use the license.

## Sub-features

- Offer Pro at the AI entry points on a computer, and stay silent on a phone.
- Enter a license code, or go and buy one.
- See the devices of the license and release one.
- Keep the code on this device, out of the synced settings.

## How to get to it (user POV)

- Settings → TaskChute Plus → `Pro settings`, on a computer only. The entry says `Active` or `Not activated`.
- There, without Pro: `License code` with an info button (`About the license code`) and `Activate`, then `Buy a license`.
- There, with Pro: the code under `License`, and under `Devices` a `Refresh` button and a `Release` button per device. If the device has no code stored, `Sign out on this device` shows in place of the list. The AI settings below are in [Choose and set up the AI](./ai-setup.md).
- Without Pro, in the add-task dialog: `AI task` under `Task type`.
- Without Pro, in the ⋯ menu (`Task settings`) of a row: `Change task type`, or `⚡ Actions`. The dialog that edits a [routine](./routines.md) shows the same note under `⚡ Actions`.
- Without Pro, with goals on: `AI` on a row of the [goal tree](./goal-tree.md), then `Advance with AI` or `Brainstorm with AI`. On the [goals screen](./goals.md), `Brainstorm with AI`.
- Each offer has the buttons `About TaskChute Plus Pro` and `Enter a license code`.

## Driving it with Playwright

Preconditions: a new vault has no license. The first spec makes one task for today and replaces the page's way of opening links, so no browser opens. No spec has a real license.

- **Ask for an AI task without Pro.** Press + (`Add new task`), then `AI task`, then `About TaskChute Plus Pro`. Run `npm run test:e2e -- specs/settings/upgrade-to-pro.spec.ts -g "the AI entry points offer Pro"`. `Upgrade to TaskChute Plus Pro` shows inside the dialog, without the fields of an AI task. The button asks for one page, the one about the license.
- **Go from the offer to the code field.** Choose `Change task type` in the ⋯ menu, then `Enter a license code`. Run `npm run test:e2e -- specs/settings/upgrade-to-pro.spec.ts -g "the AI entry points offer Pro"`, the same test. The offer is a dialog of its own. The settings open at TaskChute Plus with the code field in view.
- **Close the note in the actions dialog.** Choose `⚡ Actions`, press ✕ on the note, press `Cancel` and open the dialog again. Run `npm run test:e2e -- specs/settings/upgrade-to-pro.spec.ts -g "the AI entry points offer Pro"`, the same test. The note is gone and stays gone. The plugin has started nothing for AI.
- **Work on a goal without Pro.** Press `AI` on a goal in the tree, then `Brainstorm with AI`. Run `npm run test:e2e -- specs/goals/brainstorm-with-ai.spec.ts -g "items open the Pro dialog"`. The dialog says `Advancing or brainstorming a goal with AI needs TaskChute Plus Pro.` No session starts.
- **See no offer with Pro.** Open the add-task dialog, then `⚡ Actions`. Run `npm run test:e2e -- specs/settings/upgrade-to-pro.spec.ts -g "with a license, nothing changes"`. The license is stubbed and AI tasks are on. `AI task` is the normal choice, and neither dialog has an offer.
- **See no offer on a phone.** Open the same two dialogs in the phone layout, without a license. Run `npm run test:e2e -- specs/settings/upgrade-to-pro.spec.ts -g "on a phone, no upgrade prompt shows"`. The add-task dialog has no `Task type` at all, and neither dialog has an offer.
- **Move the code onto the device.** Partly by code: the spec saves a code into the plugin's settings as an older version did, then turns the plugin off and on by calls. Run `npm run test:e2e -- specs/settings/move-license-to-device.spec.ts`. `licenseCode` leaves the plugin's `data.json`, and the same code is in this device's local storage under `taskchute-plus.license-code`.
- **Not covered yet: entering a code.** Typing it, `Activate`, `License activated.`, the errors under the field, the info button and `Buy a license`. It needs the license service, so the specs that need Pro stub it.
- **Not covered yet: devices.** The list, `Refresh`, `Release`, the list shown when all seats are taken, `Sign out`, and the dialog `This device was released`. The closest spec, in [Choose and set up the AI](./ai-setup.md), opens the page with a made-up device and never looks at the list.
- **Not covered yet: the other offers.** The routine dialog, `Advance with AI`, the project and task rows of the tree, and the goals screen.
- **Not covered yet: the rest on a phone.** That `Pro settings` is missing there, and that the ⋯ menu has no `Change task type`.
- **Not covered yet: two different codes.** When the device already has a code, it keeps that one and drops the synced one.

## Gotchas

- Never put a real license code in a spec, a note or a picture. With Pro, `Pro settings` shows the code in full.
- `Release` asks nothing first. On a real license it takes the seat away at once.
- With a code stored and no Pro, the plugin asks the license service by itself when it loads. The move spec does not check or stub that answer.
- The settings may open in a window of their own. Wait for a new page and fall back to the first one, as the spec does.
- `Enter a license code` leaves the offer open behind the settings. Close both before the next step.
- The closed note is remembered for the vault on this device. Use a new vault to see it again.
- The stubbed license is gone after a reload.
