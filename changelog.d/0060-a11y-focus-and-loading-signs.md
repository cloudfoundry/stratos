[Accessibility: 2.2.2 Pause, Stop, Hide]
- The steps of Manage Users and Deploy Application show a loading sign
  only while something loads. Before, it stayed until a role was changed
  or the deploy had ended.

[Accessibility: 2.4.3 Focus Order]
- The keyboard focus stays near the control that was used, where it went
  back to the top of the page: after a card layout is chosen on Home,
  after "Clear" in the lists of users, and after an organization is
  removed in Manage Users.

[BugFixes]
- Manage Users no longer says "You have no organizations where you can
  manage roles" when the organizations arrive before the roles of the
  signed-in user. If those roles cannot be read, it says so and offers
  "Retry".
