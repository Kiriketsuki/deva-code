# What the relay and the push services see

An environment that publishes agent activity sends one state for each thread to its relay. The
relay stores the state and builds the pushes. Treat every new field as a disclosure.

- **Relay:** environment and thread ids, project and thread titles, model, phase, headline, short
  detail, update time, thread path, and `eventId`. The server replaces failure text with a fixed
  sentence.
- **FCM:** push token, device id, user hash, send time, alert text, and the path and ids of the
  alert's thread. Apps before 2.4.0 get the raw user id. With the activity card on, FCM also gets
  the status and titles of up to five rows.
- **APNs:** device token, alert text, the ids and path of the alert's thread, and the rows of a Live
  Activity.

## The event id

The live alert and the push of one event carry the same `eventId`. It only says "same event".

- [`AlertEventIds`](../../apps/server/src/notifications/AlertEventIds.ts) makes the id with a key
  that never leaves the server.
- A run id holds the thread id and the run number. A reader can guess the input of a plain hash and
  learn the run count, so the id needs a key.
- The relay can link two updates of one event. The id shows it nothing else.
- The relay does not send the id to FCM or APNs.
- No code may accept the id as proof of anything.
