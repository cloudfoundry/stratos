[Security Updates]
- Session ids are random 130-bit strings instead of numbers counted up
  from 1. The signed session cookie already stopped anyone forging a
  session, but the bare id is also written into Kubernetes terminal pod
  and secret annotations, where a counted-up id showed how many sessions
  existed and made the others easy to guess (#5790).
  Upgrading signs everyone out once: the sessions table is recreated.
  Kubernetes terminal pods and secrets from before the upgrade are
  removed by the regular terminal cleanup.
