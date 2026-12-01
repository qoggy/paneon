# Guided Choice Panel Specification

## Purpose

Collect and validate complete questionnaire answers with supplied choices, per-option explanations and custom answers.

## Requirements

### Requirement: Accept a choice with optional explanation

The standard choice page SHALL support choosing supplied options with or without a supplementary explanation for each selected option. Each selected option SHALL carry its own string comment, with an empty string representing no explanation; the result SHALL NOT use a shared question-level comment. Questions and options SHALL have stable identifiers so submitted answers can be mapped to the supplied content. The page SHALL retain option summaries, optional Markdown details, recommendation markers, and single/multiple selection support.

#### Scenario: Choose without explanation

- **WHEN** a person selects a valid option and supplies no explanation
- **THEN** the choice is a valid answer and its submitted data identifies the selected option

#### Scenario: Add an explanation

- **WHEN** a person selects an option and adds a change request
- **THEN** the submitted answer preserves both the option identity and the supplied explanation

### Requirement: Accept an independently written answer

The page SHALL always display the custom-answer input, without requiring a mode-switch button, and allow a person who does not accept any supplied option to write an answer without selecting an existing option. In single mode, supplied options and custom text SHALL remain mutually exclusive. In multiple mode, the person SHALL be able to select supplied options and one custom answer together, or either alone. Active selections SHALL be clearly indicated. Submitted data SHALL distinguish that custom answer from a selection and its optional explanation.

#### Scenario: None of the options fits

- **WHEN** a person writes a nonempty custom answer instead of choosing a supplied option
- **THEN** that answer can be submitted without inventing a selected option or requiring a supplied choice

### Requirement: Answer multiple questions in one page

One panel instance SHALL support answering multiple choice questions sequentially in the same browser page. The person SHALL be able to revisit and revise an earlier answer before submitting the complete set of answers. The implementation SHALL NOT require a separate panel instance for each question.

#### Scenario: Move through a set of questions

- **WHEN** the supplied input contains multiple choice questions
- **THEN** the person can answer them within one page and each submitted answer is associated with its question identifier

#### Scenario: Revisit an earlier answer

- **WHEN** a person returns to an earlier question before final submission
- **THEN** its entered answer remains available for editing

### Requirement: Submit the complete set of answers at the end

The page SHALL submit the complete set of answers only after the person explicitly submits the questionnaire at the end. Moving between questions and editing drafts SHALL NOT emit answer events. A successful final submission SHALL save one event containing the final answer for every supplied question, associated with its stable question identifier.

#### Scenario: Continue without submitting

- **WHEN** a person answers a question and moves to another question
- **THEN** the page retains the draft without emitting an answer event for the agent

#### Scenario: Submit all answers together

- **WHEN** a person completes the questionnaire and explicitly submits it
- **THEN** one event contains the final answers to all questions, including selections, supplementary explanations, and custom answers as applicable

### Requirement: Submit a single question from the answering page

When the input contains exactly one question, Choose SHALL show the question in a single column without the question directory or a separate answer summary. It SHALL offer explicit submission and correction on the answering page for both single- and multiple-selection questions. The submitted event SHALL use the existing complete-answer format with one answer.

#### Scenario: Submit the only question

- **WHEN** a person answers the only question and clicks Submit answer
- **THEN** Choose saves the answer without navigating to a summary and leaves the question available for correction

#### Scenario: Submit an incomplete single-question answer

- **WHEN** a person tries to submit an incomplete answer to the only question
- **THEN** Choose shows the error on the answering page, retains the draft, and emits no event

### Requirement: Validate answers against the original questionnaire

The input SHALL contain only a top-level questions array, with nonempty questions and options, unique scoped identifiers and valid initial selections. Top-level title and description fields SHALL be rejected. Each question SHALL retain its required title and optional Markdown description. Final submission SHALL contain exactly one answer for each input question, reject unknown or duplicate identifiers, enforce single/multiple selection cardinality, and reject blank custom answers. Answers and selected options SHALL follow their original input order. Validation SHALL preserve nonempty user text rather than silently rewriting it. Failed validation SHALL retain drafts and identify the relevant question.

#### Scenario: Provide question content without a questionnaire header

- **WHEN** input contains questions with titles and optional Markdown descriptions, without a top-level title or description
- **THEN** the input is accepted, while adding either removed top-level field is rejected

#### Scenario: Submit an invalid complete set

- **WHEN** an answer is missing, duplicated, or points to an option from another question
- **THEN** the page rejects the submission, retains all drafts, and identifies the question without emitting an event

### Requirement: A new questionnaire round uses a new panel instance

One standard choice panel instance SHALL represent one questionnaire round, which can contain multiple questions. When the agent starts a new round, the skill SHALL direct it to create a new panel instance using the ordinary run command and provide the new link. The new round SHALL NOT replace the previous round inside its existing instance. Questions and submitted answers SHALL remain associated with their originating instance.

#### Scenario: Ask follow-up questions after a submitted round

- **WHEN** the agent reads the completed answers and asks a new round of questions
- **THEN** the agent creates a new instance and provides its link while the previous round and its events remain associated with the previous instance

#### Scenario: Reuse question identifiers in another round

- **WHEN** two separate rounds use the same question identifier
- **THEN** their answers are distinguished by the panel instance and are not treated as answers from one evolving questionnaire

### Requirement: Keep explanations with their selected options

Each selected option SHALL display its own optional explanation field within the corresponding card. Switching, deselecting, or revisiting options SHALL preserve independent drafts without moving one option's explanation onto another option. Only selected supplied options and their explanations SHALL be submitted as selections containing kind: option, optionId and comment, in input option order. A selected custom answer SHALL be a sibling selection containing kind: custom and text, appended after supplied options. The question SHALL NOT have an options/custom mode in its result.

#### Scenario: Explain multiple options independently

- **WHEN** a person selects two options and writes different explanations
- **THEN** each explanation stays attached to its own option in the UI, summary, and submitted result

#### Scenario: Return to a deselected option

- **WHEN** a person deselects an option and later selects it again before submission
- **THEN** that option retains its explanation draft, while deselected options do not appear in the submitted result

### Requirement: Present a coherent question layout

The answering column SHALL start with the current question title and group it with its optional description. The page SHALL NOT display a questionnaire-level title or description, or leave an empty header on review. The answering page SHALL NOT repeat the directory's current-location information as a question-position fraction or show a separate completion counter. It SHALL retain default component styling while avoiding excessive gaps between these related elements.

#### Scenario: Read the questionnaire on a narrow screen

- **WHEN** a person views the page at a narrow viewport
- **THEN** the question, options, per-option explanations, and custom answer remain readable without horizontal page overflow

### Requirement: Combine a custom answer with supplied choices in multiple mode

The page SHALL treat a selected custom answer as a peer of supplied selections, not as a question-level explanation. Entering nonblank custom text SHALL select it without clearing supplied selections; deselecting it SHALL retain its draft without submitting it. At most one custom selection is allowed per question, and selected custom text SHALL not be blank.

#### Scenario: Select supplied options and an additional custom answer

- **WHEN** a person selects supplied options and writes an additional answer in a multiple-choice question
- **THEN** both the selected supplied options with their individual explanations and the selected custom answer are submitted together

#### Scenario: Deselect a custom answer

- **WHEN** a person deselects the custom answer in multiple mode
- **THEN** its draft text is retained but excluded from submission, and supplied selections remain unchanged

### Requirement: Keep question guidance visible

Optional question-specific Markdown SHALL remain visible below its question title while answering, without a disclosure or truncation. Long content SHALL wrap and remain fully readable on narrow screens.

#### Scenario: Read question guidance before answering

- **WHEN** a person opens a question with a Markdown description
- **THEN** the complete question description remains visible without opening a disclosure, and long content wraps within the page

### Requirement: Toggle independent option details

Clicking the currently open option's details trigger SHALL close it. Clicking a different option's trigger SHALL switch the detail content. Expanded state and accessible open/close labels SHALL match the visible pane. Wide side panes and narrow dialogs SHALL preserve answer drafts and SHALL NOT emit events.

#### Scenario: Toggle or switch option details without changing answers

- **WHEN** a person activates the open option's details trigger again or opens a different option's details
- **THEN** the details close or switch respectively, accessible expanded state matches the visible pane, drafts remain intact and no event is emitted

### Requirement: Review without forced navigation

In the summary for multiple questions, every incomplete answer SHALL be visibly identified with explicit status text, including a selected custom answer whose text is blank. Before an incomplete submission attempt, incomplete rows SHALL use neutral styling without error icons. When an incomplete final or corrected submission is rejected, invalid rows SHALL add an error icon and error color to their explicit status text. The page SHALL remain on review, retain all drafts, display an inline incomplete count and emit no event. It SHALL NOT automatically enter a question.

#### Scenario: Submit an unfinished questionnaire from review

- **WHEN** a person presses Submit while some answers are incomplete
- **THEN** review remains visible, all invalid rows retain their status with an error icon and error color, and the inline error is focused without changing the current question or emitting an event

### Requirement: Return directly from answer summaries

Every summary row SHALL be a keyboard-operable control that opens its corresponding question without discarding drafts. After review has been entered, each question SHALL offer a direct return to the summary. In questionnaires with multiple questions, Previous/Next SHALL remain available for free navigation, including unfinished questions, without events or implicit submission.

#### Scenario: Edit the first answer in a long questionnaire

- **WHEN** a person activates the first summary row, edits its answer and returns to summary
- **THEN** the first question is opened directly, all other drafts remain intact, and returning does not require traversing the remaining questions

### Requirement: Navigate through a persistent question directory

On desktop, Choose SHALL display a left question directory beside the question or summary when the input contains multiple questions. It SHALL list each input question in original order with its number, title and answer status. It SHALL distinguish the current question independently from answered status and offer answer summary as a separate entry. Long titles SHALL use single-line ellipsis, and long question lists SHALL scroll independently while keeping the current question visible after navigation.

The directory SHALL align the plain question number, single-line title and answer-status symbol in one row. Only an actually truncated title SHALL show its full original text in a Tooltip on hover or keyboard focus. Full titles SHALL remain available to accessible naming and in the main question heading. Number and status columns SHALL retain their widths. Answered SHALL display a check icon and unanswered SHALL leave the status column visually empty, with translated status text available to assistive reading and no status Tooltip. The visible heading SHALL be Questions / 问题. The current location SHALL match Markdown outline highlighting with blue semibold text and a transparent background, without number circles or an additional left indicator. The directory summary entry SHALL provide direct return to review, without a duplicate return-to-summary button below the question. Previous and Next SHALL remain available.

#### Scenario: Read a truncated question title

- **WHEN** a title exceeds its available directory width and the person hovers or keyboard-focuses its row
- **THEN** the row stays on one line with ellipsis, the full original title appears in a Tooltip and neither answers nor navigation change

#### Scenario: Read a short question title

- **WHEN** a title fits within its available directory width
- **THEN** no title Tooltip appears, including when the row is hovered or focused

#### Scenario: Read symbolic answer status

- **WHEN** a person reads a directory question
- **THEN** an answered question displays a check icon and an unanswered question leaves that space empty, without a status Tooltip, while both translated statuses remain available to assistive reading

#### Scenario: Jump directly to an unanswered question

- **WHEN** a person activates any directory question, including an unanswered question, by pointer or keyboard
- **THEN** that question opens, its heading receives focus, the directory highlights it, previous drafts remain intact, old details close and no answer event is emitted

#### Scenario: Show only answered or not answered

- **WHEN** a selected custom answer is blank
- **THEN** the directory shows not answered, does not count that question as answered and does not prevent navigation; the directory uses only answered and not answered statuses

#### Scenario: Open summary directly

- **WHEN** a person activates the summary entry before answering all questions
- **THEN** the existing summary opens and gains the current-location highlight without validation or submission, and directory questions remain available

#### Scenario: Navigate a long question list

- **WHEN** Previous or Next opens a question outside the directory's visible scroll area
- **THEN** the directory scrolls enough to reveal its current item without changing drafts or scrolling the page to the directory

#### Scenario: Read the simplified question and summary headers

- **WHEN** a person reads a question or opens summary
- **THEN** the directory has no completion counter and the question header has no position fraction; summary shows one Answer summary heading with completion progress, and navigation to summary focuses that heading

#### Scenario: Distinguish unanswered items from submission errors

- **WHEN** a person opens summary with incomplete answers before trying to submit
- **THEN** incomplete statuses use neutral styling without exclamation marks, and only a rejected submission activates the existing error emphasis without changing completeness or validation

### Requirement: Select the custom answer when its text is edited

Editing custom-answer text SHALL select the custom answer regardless of whether the edited value is nonblank, whitespace or empty. Single mode SHALL use its existing exclusive selection behavior; multiple mode SHALL retain supplied selections. Subsequent explicit selection or deselection SHALL remain available. Existing final-submission validation SHALL remain unchanged.

#### Scenario: Edit custom text after selecting a supplied option

- **WHEN** a person selects a supplied option and edits the custom-answer input, including entering whitespace or clearing its text
- **THEN** Other becomes selected, the supplied choice is excluded in single mode and retained in multiple mode, and no event is emitted

#### Scenario: Select another answer after editing

- **WHEN** a person explicitly selects a supplied answer in single mode or deselects Other in multiple mode after editing custom text
- **THEN** that explicit selection takes effect while the custom-text draft is retained
