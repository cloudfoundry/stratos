[Accessibility]
- The user menu, Recent activity and Copy UAA tokens panels close with
  one Escape when opened from the keyboard. A control's tooltip now
  hides when the control is used by keyboard, as it does for a click.
- In lists, each row (and each card in card view) ends with a choice
  shown while it has focus: "Next app: <name>" or "Back to top of this
  app". The last row offers "Back to first app", and a "Back to first
  app on this page" stop follows the paging controls. Each list names
  its own rows (app, route, service instance, ...). Lists whose rows
  are parts of one application (live instances, autoscaler metric
  charts) have no choice.
- On Home, each endpoint card ends with the same choice: "Next card:
  <name>" or "Back to top of this card"; the last card's choice goes
  to the first card. It shows only when more than one card is on Home.
- A card with no link or button, such as Application Info or Health
  Check on an app's Summary tab, is now one Tab stop, and each metrics
  chart and autoscaler metric chart is one Tab stop named by its title.
- The firehose's message type filters are their own F6 region.
