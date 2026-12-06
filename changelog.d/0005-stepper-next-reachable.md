[Accessibility: 3.3.1 Error Identification]
- Next in a stepper or form stays in the Tab order while its step is
  not complete, shown faded. Pressing it does not move on: the step's
  fields show their errors, also fields not typed in yet, a reason
  shows above the buttons until the step is complete, and focus moves
  to the first field with an error. Before,
  Next could not be reached by Tab until the step was complete, and
  nothing said what was missing.
- A form field's error is read after its name. The field no longer
  points screen readers at a hint that is not there.
- A select with an error is marked invalid, shows a red border, and
  its error is read after its name. Before, only the text showed.

[Accessibility: 3.3.2 Labels or Instructions]
- A field that a form requires by its validator alone, such as the
  Cloud Foundry endpoint's Name, shows the required star and tells
  screen readers it is required.

[Accessibility: 4.1.2 Name, Role, Value]
- VoiceOver no longer reads an empty required field as "invalid data"
  before anything has been typed in it.
