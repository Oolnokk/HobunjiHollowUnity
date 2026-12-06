# Pingdort mail delivery

Register authored content once per boot (stable IDs must not be reused for different letters), then queue it from the appropriate existing quest/NPC event:

```js
MailDelivery.register({ id: 'quest-letter-id', title: 'Letter title', from: 'NPC name', body: 'Authored text.' });
MailDelivery.send('quest-letter-id');
```

No story letter is automatically sent by this feature; the sole built-in letter is a repeatable dev-only test. Mail is character-scoped like other personal key items. The existing key owner persists queued, received and read IDs; internal markers are hidden, and a received ID takes precedence over a leftover queued marker after interruption. Actual delivery waits for the recipient to be outdoors and not paused, in a dialogue or fighting. The dropped sprite is an automatic delivery, not a loose pickup. If the presentation assets fail, the letter is still delivered and a diagnostic is logged. A map change cancels and retries an undelivered flight. The reader reuses the Foundry proposal paper, scrolling and controller actions, without purchase controls. Opening a page marks that letter read; letters stay available afterward. The Pack, Inventory, Key Items category and menu button pulse while any letter remains unread.

The developer panel has **Send test letter** and **Copy mail diagnostics**. A test letter is the only letter the dev button may reset. The courier uses one scheduler subscriber with an idle gate and only one active presentation. The native pingdort rig and existing layered-scroll compositor supply the bird and brown-bound paper; no additional sprite renderer or generated outline is used.
