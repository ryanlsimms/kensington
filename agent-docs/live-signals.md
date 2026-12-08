# Live signals

> Index for live signals, which share state between connected browsers. State lives on the server under a string name, and every client that subscribes to that name sees writes from any other client. Open only the file that matches the task.

| Task | Read |
|---|---|
| What live signals are, client entry, bundling with esbuild | [live/basics.md](live/basics.md) |
| Server entry with Express and `ws`, or Bun and Hono | [live/server.md](live/server.md#server-entry) |
| Persistence and persistence policy | [live/server.md](live/server.md#persistence-backend) |
| Restrict which clients or roles can read or write | [live/server.md](live/server.md#canread--canwrite) |
| Read, write, or subscribe on the server | [live/server.md](live/server.md#server-side-liveget--liveset) |
| Atomic read-modify-write, such as a counter, list append, or toggle | [live/basics.md](live/basics.md#atomic-updates-with-setfn) |
| Connection drop, status, and a reconnect button | [live/basics.md](live/basics.md#connection-drop-and-recovery) |
| Mixing live and local signals in one component | [live/basics.md](live/basics.md#mixing-live-and-local-signals) |
| Reference one live signal from several modules | [live/basics.md](live/basics.md#live-signals-declare-each-name-once) |
| Group per-entity signals, such as an auction, document, or room | [live/patterns.md](live/patterns.md#organizing-per-entity-signals-with-a-domain-factory) |
| Presence, adding this tab on connect and removing it on close | [live/patterns.md](live/patterns.md#joining-a-presence-list-on-connect) |
| Keep a live signal subscribed during conditional rendering or a tab swap | [live/patterns.md](live/patterns.md#the-auto-unsubscribe-trap-transient-teardown-during-construction) |
| `.stop()` a live signal or prevent auto-disposal | [live/patterns.md](live/patterns.md#stop-and-auto-disposal) |
| A list that many clients write to, with heartbeat | [recipes/presence.md](recipes/presence.md) |
