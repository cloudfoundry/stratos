[Chores]
- The Kubernetes unit tests no longer print errors for the dashboard
  tab's iframe. happy-dom loaded the iframe's page over the network
  and aborted the request when the test ended (an AbortError and a
  NetworkError), and the first fix printed an "Iframe page loading is
  disabled" error for each page it skipped. The tests now only set the
  frame's URL.
