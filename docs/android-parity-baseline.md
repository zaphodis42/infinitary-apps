# Android parity baseline

This page is A0's source-to-acceptance ledger for the Android companion proposed by INA-7; it defines parity with the iPhone and iPad outcomes, not shared implementation.

## Baseline and reading rules

INA-7 recorded `c504a6b6151c5c17de16039f24508d1d1e761d26` as its planning snapshot on 2026-12-02; that snapshot had no tracked Android app and described protocol 16.0.0 with paired-view floor 15.
The current checked-out source baseline for this A0 ledger is `c96a404a7eaef48c92f3cc83434dd6cdaec2d416`; its maintained sources below include capabilities added or made more explicit after the INA-7 snapshot.
The snapshot is historical evidence, not the current implementation baseline; Android builders must recheck this page against the source revision they build on.
Each acceptance check is a proposed Android check, not evidence that Android behavior exists or has passed.
A source path is the owning baseline; linked journey parts and unit tests are evidence targets, and their coverage must be reviewed before a behavior is marked complete.
The phone check's canonical part list is `scripts/phone-test-plan.ts` (`PHONE_PARTS`); `docs/ios.md`, “Disposable verification,” defines the device assignments and repeat rules.

## Capability ledger

| A0 key | iOS capability and user outcome | Android acceptance check | Current iOS source baseline and evidence target | Owner from INA-7 | Android validation boundary |
| --- | --- | --- | --- | --- | --- |
| `join` | Join by QR, paste, opened link, confirmed address or Nearby suggestion; discovery only proposes an address and never authorizes a join. | With local fixtures and a disposable home, join over a supported private route and reject malformed, unsupported, used and expired one-use links without creating a device; an unavailable route fails before pairing. Require explicit address confirmation, and never treat a Nearby announcement as consent. Verify Local Network and camera denial leave the typed/paste routes usable; an SSH key refusal or changed key runs no command, and declining the first fingerprint leaves no paired device. | `docs/ios.md` “Joining and trust”; `ios/Infinitary/InfinitaryApp/CodeScanner.swift`, `NearbyComputers.swift`, `PhoneAddressSheet.swift`; `ios/Infinitary/InfinitaryKit/Sources/InfinitaryKit/JoinLink.swift`, `SSHJoin.swift`; `ios/Infinitary/InfinitaryKit/Tests/InfinitaryKitTests/TrustTests.swift`, `SSHJoinTests.swift`; `ios/Infinitary/InfinitaryTests/PhoneAddressJoinTests.swift`; `PhoneJourney+JoinRead.swift`, `PhoneJourney+Address.swift`, `PhoneJourney+Sample.swift`; `src/core/devices/pairing.ts`, `pairing.test.ts` (spent/expired invitation refusal). | A2 platform/release; A4 desktop/contract; A5 Android client/transport | Local fixture; emulator and physical device after A2 |
| `trust` | Pair with a one-use invitation using the exact computer pin and phone identity; do not send a code after wrong-pin preflight or repeat an uncertain pairing request. | On a disposable host and emulator, verify the Android phone identity’s private key is non-exportable; A0 selects no key-storage implementation. Verify TLS 1.3 mutual authentication and exact pinning. A wrong pin stops before the pairing POST, and no timeout repeats an uncertain request. An explicit paired refusal alone may retry once with the same phone identity after confirmation; wrong-key preflight and stale/changed host keys never authorize a pairing. | `ios/Infinitary/InfinitaryKit/Sources/InfinitaryKit/PhoneIdentity.swift`, `PinnedTransport.swift`, `ReadOnlySession.swift`; `ios/Infinitary/InfinitaryKit/Tests/InfinitaryKitTests/TrustTests.swift`; `ios/Infinitary/InfinitaryTests/PhoneTransportSecurityTests.swift`, `PhoneAddressJoinTests.swift`; `ios/Infinitary/InfinitaryKit/Tests/InfinitaryKitTests/SSHJoinTests.swift`; `docs/devices.md`, `docs/connection.md`. Android cryptographic implementation remains an A1 proof. | A1 Android trust/security; A4 desktop/contract; A5 Android client/transport | A1 disposable host and Android device/emulator; no real keys |
| `homes` | Keep several paired computers, choose one explicitly, and preserve identity and records safely across relaunch, leave, forget and upgrade. | With two disposable homes, verify only the selected home is shown and records survive relaunch/upgrade; distinguish confirmed Leave (remote close plus local removal), local Forget while unreachable, and remote removal; retain device identity and prove interrupted save is old-or-new atomic. | `ios/Infinitary/InfinitaryKit/Sources/InfinitaryKit/PhoneKeptMacs.swift`, `PhoneHomeMove.swift`, `PhoneIdentity.swift`; `PhoneKeptMacsTests.swift`, `PhoneHomeMoveTests.swift`, journey `PhoneJourney+Homes.swift`; `docs/saved-data-compatibility.md`. | A5 Android client/transport | Fixture plus disposable homes; emulator and device upgrade proof |
| `view` | Read a computer through the paired view with capability/version negotiation, ordered catch-up, replay, reconnect and explicit home switching; never run work on the phone. | Against current host fixtures, verify phone-view admission, old-host refusal, unchanged iOS pairing compatibility and current protocol/view negotiation. Join and reconnect over a supported private route; when no supported route is reachable, fail closed without changing the paired identity. Verify split frames, slow catch-up, replay and reconnect; test the negotiated plain-message exception while photos and card/task changes remain refused, and prove Android cannot originate worker/home authority. | `ios/Infinitary/InfinitaryKit/Sources/InfinitaryKit/ReadOnlySession.swift`, `PhoneFrame.swift`, `PhoneRecordRules.swift`; `PhoneFrameTests.swift`, `PhoneRecordRulesTests.swift`, `PhoneJourney+JoinAway.swift`, `PhoneJourney+JoinRead.swift`; `docs/connection.md`, `docs/view.md`, `docs/ios.md`. | A4 desktop/contract; A5 Android client/transport | Host fixtures plus disposable paired host; emulator, weak-link/device proof where required |
| `sample` | Open the sample without a pairing or durable network data. | With clean local app data and an instrumented request boundary, exercise actual sample cards, messages and tasks and assert that no network request is attempted; verify no identity, pairing, saved computer or widget record is created and leaving returns to join. | `ios/Infinitary/InfinitaryKit/Sources/InfinitaryKit/PhoneSample.swift`, `ios/Infinitary/InfinitaryApp/PhoneWorkspace.swift`; `PhoneJourney+Sample.swift`, `PhoneLookTests.swift`; `docs/ios.md`, “The sample.” | A5 Android client/transport | Offline local app data only; count attempted requests |
| `cards` | See Home, crew and interactive cards; browse live, past, aside, revised and withdrawn records and their threads. | With host fixtures, verify ordering, live/Past/aside/revision/withdrawal, annotations, diagrams, recordings, browser handoff and safe external links; authored content must not press native controls or execute a computer-only handoff on the phone. Also verify exact thread target and stale-answer refusal. | `ios/Infinitary/InfinitaryApp/PhoneCards.swift`, `PhoneCardRow.swift`, `PhoneCardParts.swift`; `ios/Infinitary/InfinitaryKit/Sources/InfinitaryKit/PhoneCardDeparture.swift`, `PhoneConversation.swift`, `PhoneRecordRules.swift`; `PhoneJourney+CardsNew.swift`, `PhoneJourney+CardsRevise.swift`, `PhoneJourney+CardsReads.swift`, `PhoneJourney+CardsNotes.swift`. | A6 Android core experience | Fixture cards plus disposable paired host; Android UI checks |
| `answers` | Answer interactive card forms, including required actions, previews, write-ins and grouped choices, only for the card that declared them. | With typed card fixtures, verify required/unpicked and write-in states, revision invalidation, run-card choices remain bound to their rows, and native merge/settle/required-action controls preserve exact host authority; verify refusal restores carried photo/note choices and older-host fallback is safe. | `ios/Infinitary/InfinitaryApp/PhoneCardActions.swift`, `PhoneCardBodies.swift`; `ios/Infinitary/InfinitaryKit/Sources/InfinitaryKit/PhoneChoiceCarry.swift`, `PhoneCardDrafts.swift`; `PhoneJourney+CardsForm.swift`, `PhoneJourney+CardQuestions.swift`, `PhoneJourney+CardsDrafts.swift`; `docs/card-authoring.md`, `docs/live-prototype-security.md`. | A6 Android core; A7 settings/authority | Fixture cards and real typed action boundary |
| `html` | Render bundled card and panel HTML safely, with declared local reads/actions and no network access. | Exercise the Android WebView sandbox with allowed local content, denied network/navigation, undeclared read/action, ended-card state and a typed bridge; verify no page can acquire broader phone or host authority. | `ios/Infinitary/InfinitaryApp/PhoneCardBodies.swift`, `CardWebView.swift`, `PanelWebView.swift`; `docs/ios.md`, “Cards on the phone” and “Panels”; `PhoneJourney+CardsReads.swift`, `PhoneJourney+Panels.swift`; `docs/ui-plugins.md`, `docs/live-prototype-security.md`. | A6 Android core experience | Local HTML fixtures; no network; sandbox bridge checks |
| `tasks` | Browse task groups and records; start, continue, steer or interrupt work on the paired computer, subject to the host's actual authority. | Against a disposable host, verify task menu and Crewmate transcript outcomes, exact start/continue/steer/interrupt authority, pinned/backlog states, list position through task updates, and honest pending/refused/uncertain results; no task update moves work to a different authority. | `ios/Infinitary/InfinitaryApp/PhoneTasks.swift`, `PhoneTaskRecord.swift`; `ios/Infinitary/InfinitaryKit/Sources/InfinitaryKit/PhoneTaskFacts.swift`, `PhoneWork.swift`, `PhoneSent.swift`; `PhoneJourney+TalkTasks.swift`, `PhoneJourney+TasksRest.swift`, `PhoneJourney+TaskUpdates.swift`; `docs/task-record.md`, `docs/required-actions.md`. | A6 Android core experience | Task fixtures plus disposable paired host |
| `activity` | View Activity with its own project filter and open the correct task or card; Tasks owns tag filtering and search. | With multi-project fixtures, verify Activity’s separate project filter, cross-tab focus, empty states and exact destination after tap/refresh; verify tag filtering and search remain in Tasks. | `ios/Infinitary/InfinitaryApp/PhoneProjectFilter.swift`, `PhoneCrewGroups.swift`, `PhoneTaskRecord.swift`; `ios/Infinitary/InfinitaryKit/Sources/InfinitaryKit/PhoneProjectFocus.swift`, `PhoneTaskList.swift`; `PhoneJourney+ProjectFilter.swift`, `PhoneJourney+JoinActivity.swift`, `PhoneJourney+TasksRest.swift`. | A6 Android core experience | Activity/task fixtures; real UI navigation |
| `messaging` | Send messages, dictate through the system keyboard, keep a device-local draft and recent conversation, and take back or replace only when eligible. | Test composition, keyboard dictation input, a local draft kept while out of reach, reconnect, duplicate prevention and eligible take-back/replace receipts; an uncertain send is not repeated automatically, and the check does not require message drafts to sync between homes. Do not add a voice service. | `ios/Infinitary/InfinitaryApp/MessageComposer.swift`, `PhoneConversationSheet.swift`; `ios/Infinitary/InfinitaryKit/Sources/InfinitaryKit/PhoneConversation.swift`, `PhoneDraftSync.swift`, `PhoneTakeBack.swift`, `PhoneSent.swift`; `PhoneJourney+TalkCompose.swift`, `PhoneJourney+TalkDrafts.swift`, `PhoneComposerSendTests.swift`. | A6 Android core experience | Disposable host messaging and keyboard UI; no model service |
| `media` | Choose and send photos, and open/download/cancel/share card files with progress and refusal states. | On emulator/system-picker fixtures, verify bounded photo selection reaches the paired host, cancellation/permission denial and file progress/cancel/cleanup/refusal; open the intended file in Android’s native share surface and remove temporary data after handoff. The iPad share popover remains iOS source evidence, not an Android interface requirement. | `ios/Infinitary/InfinitaryApp/CardMediaView.swift`, `PhoneCardFileRows.swift`; `ios/Infinitary/InfinitaryKit/Sources/InfinitaryKit/PhoneCardFiles.swift`; `PhoneJourney+CardsMedia.swift`, `PhoneJourney+CardsFiles.swift`, `PhoneCardFilesTests.swift`; `docs/files.md`. | A6 Android core experience | Disposable files and Android system picker/viewer |
| `panels` | Use installed panels and their cards/taps as a surface over the same paired host, not as a second authority. | Load a fixture panel through the declared interface; verify title-row controls, panel cards, task/card taps, typing and denied undeclared operations match Home behavior. | `ios/Infinitary/InfinitaryApp/PhonePanels.swift`, `PhonePanelCardPane.swift`; `ios/Infinitary/InfinitaryKit/Sources/InfinitaryKit/PhonePanels.swift`, `PhonePanelCards.swift`; `PhoneJourney+Panels.swift`; `docs/personal-panels.md`, `docs/ui-plugins.md`. | A6 Android core experience | Local fixture panel plus disposable paired host |
| `settings` | View eligible Settings pages and appearance, project policies, runbooks, usage, intelligence and automation at their existing authority. | Compare each in-scope page and its read-only or editable boundary with the iOS behavior; verify hidden/refused actions stay unavailable and settings use their owning desktop contracts. | `ios/Infinitary/InfinitaryApp/PhoneSettingsSheet.swift`, `PhoneSettingsParts.swift`, `PhoneProjectsPage.swift`, `PhoneRunbooksPage.swift`, `PhoneUsagePage.swift`, `PhoneIntelligencePage.swift`, `PhoneAutomationPage.swift`; `PhoneJourney+SettingsPages.swift`; `docs/ios.md`, “Settings pages in the computer's words.” | A7 Android settings/authority | Fixture settings; owner-defined host changes |
| `protected` | Ask for or bring an eligible secret, and approve protected operations only with exact operation, challenge and required local authentication. | With disposable fixtures and no real secret/account, verify enrolled device approval, exact-operation binding, protected input, authentication success/cancel/failure, stale challenge, replay, refusal and no secret enumeration/export. | `ios/Infinitary/InfinitaryKit/Sources/InfinitaryKit/PhoneSecretAsk.swift`, `PhoneSecretBring.swift`, `PhoneSecrets.swift`, `ApprovalKey.swift`; `ios/Infinitary/InfinitaryKit/Tests/InfinitaryKitTests/PhoneSecretAskTests.swift`, `PhoneSecretBringTests.swift`, `ApprovalAuthenticationTests.swift`, `ApprovalTests.swift`; `PhoneJourney+CardsSecret.swift`, `PhoneJourney+CardsSecretBring.swift`; `docs/secrets.md`, `docs/required-actions.md`. | A7 Android settings/authority | Disposable auth/secret fixtures; no real secret/account |
| `google` | Complete Google setup/sign-in/return/sign-out through the existing home-owned integration. | Use a fake home-owned Google client and callback; verify setup, sign-in, cancellation, invalid/replayed callback, both browser-return paths, correct-home return and sign-out; never introduce Android app login or Firebase Auth. | `ios/Infinitary/InfinitaryKit/Sources/InfinitaryKit/PhoneGoogle.swift`, `PhoneSignInReturn.swift`; `ios/Infinitary/InfinitaryApp/PhoneGoogleSection.swift`; `PhoneGoogleClientTests.swift`, `PhoneSignInReturnTests.swift`, `PhoneJourney+Google.swift`; `docs/google-verification.md`. | A7 Android settings/integration | Fake callback; no account or credentials |
| `takeover` | Request home update or takeover and follow the moved home without silently re-pairing or switching. | With disposable homes, verify home update and takeover; require explicit confirmation and fresh local authentication for takeover, preserve device identity, reject stale/mismatched ownership and follow only the accepted destination. | `ios/Infinitary/InfinitaryKit/Sources/InfinitaryKit/PhoneHomeUpdate.swift`, `PhoneTakeOver.swift`; `ios/Infinitary/InfinitaryApp/PhoneHomeUpdateViews.swift`, `PhoneTakeOverSection.swift`; `PhoneHomeUpdateTests.swift`, `PhoneTakeOverTests.swift`, `PhoneJourney+TakeOver.swift`. | A7 Android settings/authority | Disposable homes and OS authentication fixture; no live account |
| `layout` | Keep the interface usable on compact phones, landscape iPad and fold postures; support text scaling, themes, RTL, keyboard/focus, reduced motion, touch and stylus outcomes actually present on iOS. | On emulator size fixtures and physical device where A2 requires it, cover compact/wide/fold postures, text scaling, RTL, focus/back/keyboard, reduced motion, touch and Android screen-reader routes; map the tested iPad Pencil composer placement and opt-out; do not claim unverified stylus equivalence. Change the device-local theme and verify app/card recoloring, persistence after relaunch, and no effect on the paired computer or another device. | `ios/Infinitary/InfinitaryApp/PhoneWorkspace.swift`, `PhoneAppearance.swift`, `PhoneTextSize.swift`, `PhoneColorTheme.swift`, `PhoneSceneViewport.swift`; `PhoneJourney+Fold.swift`, `PhoneJourney+Languages.swift`, `PhoneJourney+KeyboardPinned.swift`, `PhoneJourney+TalkCompose.swift`; `PhoneFoldSplitTests.swift`, `PhoneTextSizeTests.swift`, `PhoneNarrowLayoutTests.swift`, `PhoneLookTests.swift`; `docs/keyboard.md`, `docs/themes.md`. | A2 Android platform; A8 Android design/platform UX | Emulator sizes plus physical/foldable device when A2 requires |
| `language` | Show localized product language and generated theme/message assets consistently with the desktop and iOS sources. | Generate Android messages/theme from their owning sources, check all shipped locales and RTL, and fail drift checks when generated Android output differs; do not hand-maintain translations. | `ios/Infinitary/InfinitaryKit/Sources/InfinitaryKit/PhoneMessages.generated.swift`, `PhoneColorThemes.generated.swift`; `ios/Infinitary/InfinitaryApp/PhoneCardWords.generated.swift`, `PhoneTheme.generated.swift`; `PhoneJourney+Languages.swift`; `docs/i18n.md`, `docs/themes.md`. | A8 Android design/platform UX | Generated catalog and RTL test fixtures |
| `push` | Receive eligible sealed card/reply alerts; show limited lock-screen content, open the exact card, process withdrawals and reconcile against the paired computer. | With local fixtures, verify permission refusal prevents registration and turning Notifications off sends null on the next host welcome, clearing the existing address, grant and key. Suppress a system alert while the app is open, in front and in reach when the in-app notice shows; verify alerts return while away. A card sealed for one computer cannot be opened with another’s key; a missing/wrong key or malformed seal reveals only generic relay words, and the relay request contains no card title, body, ID or key. Rotate to the current push address and grant; reject stale grants and older renewal letters that would replace newer registration state. Withdraw only the named push, preserving a newer unread alert for the same card. Keep the simulator journey distinct: it checks registration, a generic stand-in-relay alert and a tap back into the app, not notification-extension decryption. After separate staging approval, a real Android device must prove provider acceptance versus delivery, presence holds, cold/Past routing, per-home rejection, renew/stop letters and best-effort withdrawal; opening reconciles authoritative state. | `ios/Infinitary/InfinitaryKit/Sources/InfinitaryKit/PhonePush.swift`, `PhoneIdentity.swift`; `ios/Infinitary/InfinitaryKit/Sources/InfinitaryPush/PhonePushSeal.swift`, `ios/Infinitary/InfinitaryNotifications/NotificationService.swift`; `ios/Infinitary/InfinitaryApp/PhonePushApp.swift`, `PhonePushSection.swift`; `ios/Infinitary/InfinitaryKit/Tests/InfinitaryKitTests/PhonePushTests.swift`, `src/core/phonePush.ts`, `src/core/phonePush.test.ts`; `ios/Infinitary/InfinitaryUITests/PhoneJourney+Push.swift`; `docs/phone-push.md`. The simulator journey leaves generic relay words because it does not run the notification extension. Android provider/relay support is not established by this baseline. | N1 desktop notification contract; N2 relay/operations; N3 Android alerts/device QA | Staging provider/relay only after separate approval; real device needed for closed-app proof |
| `widget` | Show a read-only Home Screen widget for the selected computer with bounded glance data, freshness, theme and exact destinations. | With local widget fixtures, verify selected-home privacy, stale/locked/cleared states, exact card/task destination, no write path, and use of the phone’s device-local theme. After approved staged push/device proof, verify freshness updates only from matching newer sealed facts and reject old or wrong-home data. | `ios/Infinitary/InfinitaryKit/Sources/InfinitaryGlance/PhoneGlance.swift`, `PhoneGlanceFacts.swift`; `ios/Infinitary/InfinitaryWidget/GlanceView.swift`, `InfinitaryWidget.swift`; `PhoneGlanceTests.swift`; `docs/ios.md`, “The Home Screen widget.” | A8 local device surface; N3 alert refresh | Local widget fixture; physical launcher only where platform behavior is claimed |
| `shortcut` | Offer three Shortcuts outcomes: send a message, check what waits, and open a waiting card, with local-auth protection and no automatic repeat. | Invoke each Android-native entry point with fixtures: Message your first mate must send once with no automatic retry; Check what’s waiting distinguishes live from dated cached facts; Open a waiting card opens that exact card or falls back to Home; verify authentication, cancellation and selected-home isolation. | `ios/Infinitary/InfinitaryKit/Sources/InfinitaryKit/PhoneShortcuts.swift`, `PhoneIntents.swift`; `ios/Infinitary/InfinitaryApp/PhoneShortcuts.swift`; `PhoneShortcutTests.swift`, `PhoneShortcutSendTests.swift`; `docs/ios.md`, “Shortcuts.” | A8 Android platform UX | Native entry-point fixtures; physical platform proof when required |
| `diagnostics` | Send optional usage diagnostics only through the paired computer and its diagnostics switch. | Verify the phone hands only eligible documented events to the paired host; when its Diagnostics switch is off, the host drops the event and keeps/transmits nothing externally; no phone-to-vendor route or person-linked identity is added. | `ios/Infinitary/InfinitaryKit/Sources/InfinitaryKit/PhoneDiagnostics.swift`; `PhoneDiagnosticsTests.swift`; `src/core/sharing/sharingService.ts`, `src/core/sharing/sharingService.test.ts` (`recordPhone`); `docs/sharing.md`, “A phone's events”; `docs/ios.md`, “Joining and trust.” | A5 paired-session privacy boundary | Paired-host fixture with diagnostics both enabled and disabled |
| `release` | Install and update through the selected invited-test channel without changing the desktop or iOS release path. | Prove Android package identity, signed upgrade continuity and rollback/recovery only in the separately approved release track; keep signing and publication out of ordinary checks and do not imply an Android store/account is selected. | `docs/ios.md`, “Installing on a phone,” “TestFlight releases,” and “App Store releases”; `ios/Infinitary/Infinitary.xcodeproj/`; `docs/local-code-signing.md`, `docs/alpha.md`. Android distribution remains an R0/R1 decision and proof. | A2 platform/distribution policy; R0 CI/release; R1 independent QA/security | No Android publication/signing in A0; isolated release rehearsal in R0 |

## Reverse coverage and canonical phone-part map

This reverse map starts from maintained iOS documentation, the accepted INA-7 six-group scope and the current `PHONE_PARTS` list; it prevents an A0 row from being the only source of claimed coverage.

| Accepted INA-7 full-parity outcome group | A0 capabilities covered |
| --- | --- |
| Join and stay connected | `join, trust, homes, view, sample` |
| See and direct work | `cards, answers, html, tasks, activity, messaging, media, panels` |
| Review and approve | `answers, protected, google, takeover, settings` |
| Fit the device | `layout, language, widget, shortcut` |
| Hear about new work | `push, widget` |
| Use it outside the app | `widget, shortcut` |

### Reverse map from current iOS source and published help

The iOS engineering page and public phone help are reverse inputs, not merely citations; this table assigns each source section to one or more acceptance rows.

| Maintained iOS source section | A0 capability keys |
| --- | --- |
| Joining and trust | `join, trust, homes, view, sample` |
| Reading and returning | `view, activity, tasks, panels` |
| Cards on the phone | `cards, answers, html, media, protected` |
| Native shell and component ownership | `layout, language` |
| Panels | `panels, html` |
| Talk and tasks | `messaging, tasks, activity, media` |
| Card pushes | `push` |
| The Home Screen widget | `widget, push` |
| Shortcuts | `shortcut, messaging, tasks, cards` |
| Google in Settings | `google` |
| Settings pages in the computer's words | `settings, protected, diagnostics` |
| Installing on a phone | `release` |
| TestFlight releases | `release` |
| App Store releases | `release` |
| Disposable verification | `join, trust, view, cards, layout, push` |
| Generated and bundled assets | `language, layout, html` |

| Published iPhone and iPad help section | A0 capability keys |
| --- | --- |
| Getting it | `release` |
| Join your computer | `join, trust` |
| Look around a sample | `sample` |
| More than one computer | `homes` |
| What it shows | `cards, tasks, activity, panels` |
| Open a card's files | `media` |
| Your phone's own theme | `layout, language` |
| Read a card on an open foldable iPhone | `layout` |
| Talk to your first mate | `messaging, media` |
| Infinitary on your Home Screen | `widget, push` |
| Shortcuts and Siri | `shortcut` |
| Settings on the phone | `settings, google, protected, takeover` |
| When your computer is out of reach | `view, push, widget` |
| Leave or remove | `homes, trust, push` |

### Android platform and language prerequisites

These are proposed checks, not platform support claims; A2 must verify current Android API, device and distribution limits before any equivalent is promised.

| Approved-plan platform outcome | A0 capability keys | Required Android proof and unresolved boundary |
| --- | --- | --- |
| Camera, nearby/local-network discovery, runtime permission and SSH address/fingerprint behavior | `join, trust` | Emulator fixtures cover permission denial and refusal; A2 establishes supported physical devices, discovery APIs and SSH behavior before implementation pins. |
| System browser return, photo/file pickers, OS back, lifecycle, process death and background limits | `google, media, layout, view` | Fake callbacks and disposable fixtures are local checks; A2 records which APIs and Android versions support each flow. |
| Compact, tablet, foldable/hinge, keyboard, screen reader, touch, font scaling, RTL and reduced motion | `layout, language` | Emulator size classes cover layout; A2 names physical device evidence for fold and accessibility behaviors that emulator fixtures cannot establish. |
| Notification permission, provider delivery while backgrounded/closed, widget refresh, launcher and shortcut surfaces | `push, widget, shortcut` | Local fake relay covers protocol; N0/N2 approve provider/staging, and N3 requires a real device for closed-app delivery. Platform coverage remains unverified until then. |
| Minimum/current/target SDK, Play or direct distribution, signing and upgrade path | `release` | R0 verifies current distribution rules and isolated upgrade continuity; A0 selects neither a store nor a signing identity. |
| All shipped language catalogs and generated theme/message parity | `language, layout` | Generate from the existing owners and check all nine supported translations plus Arabic RTL; no Android translation source is introduced here. |

Every canonical iOS part ID below maps to its capability row or rows; those rows are the single source for ownership and validation boundaries.
Each part row keeps only its own additional assertion.
A `PHONE_PARTS` addition, removal or rename must update this projection and pass the drift check in `tests/android-parity-baseline.test.ts`.

| Canonical `PHONE_PARTS` ID | A0 capability keys | Additional acceptance assertion |
| --- | --- | --- |
| `join-read` | `trust, view, layout` | The iPad-specific Settings identity and wide-stage sidebar are checked in this part. |
| `join-activity` | `view, activity` | Initial snapshots and Activity catch-up at the bottom. |
| `join-away` | `trust, view, homes` | Leave, local Forget, remote removal and reconnect boundaries. |
| `talk-tasks` | `tasks, layout` | Task controls and iPad sidebar/Tasks layout. |
| `task-updates-bottom` | `tasks` | Updated list starts at the bottom without losing the intended position. |
| `task-updates-middle` | `tasks` | Update preserves a middle scroll position. |
| `task-updates-finish` | `tasks` | A task family finishing preserves list position. |
| `task-updates-start` | `tasks` | A task family starting preserves list position. |
| `task-updates-finish-middle` | `tasks` | Completion in the middle preserves position. |
| `task-updates-open-done` | `tasks` | A completed task opening at the bottom preserves position. |
| `task-updates-short` | `tasks` | Short lists preserve position when updated. |
| `task-updates-finish-short` | `tasks` | A finishing family that fits preserves position. |
| `talk-drafts` | `messaging` | An unsent message draft remains available while offline; a reconnect or unconfirmed send does not cause automatic resend. This part does not assert draft sync between homes. |
| `cards-merge` | `cards, answers` | Native merge-card choices target the correct card and preserve host gating. |
| `cards-files` | `media` | File rows, progress, cancellation, system viewer and iPad share popover. |
| `cards-form` | `answers` | Required answers, write-ins and exact card targets. |
| `cards-media` | `media, html` | Photos and card body rendering use bounded, safe content. |
| `address` | `join, trust` | Confirmed address/SSH route, fingerprint refusal and iPad number keyboard. |
| `pick` | `cards, answers` | A card menu choice survives workspace redraw. |
| `cards-revise` | `cards` | A revision keeps the intended thread visible. |
| `cards-top-bar` | `cards, answers` | Choice controls and the card top bar remain actionable. |
| `cards-revised-scroll` | `cards, answers` | A revised long card remains scrollable to its choices. |
| `project-filter` | `activity, tasks` | Project focus, tag row, Activity and message context; iPad wide layout. |
| `project-filter-cards` | `activity, cards` | Project focus filters Home cards and release through All projects or notice tap. |
| `tasks-rest` | `tasks` | Parked and externally movable tasks appear in the intended Working order. |
| `scene-drift` | `layout` | First mate scene position remains stable after card dismissal. |
| `cards-new` | `cards, layout` | New-card notice walks eligible cards once; open Duo pager spans both displays. |
| `cards-reader` | `html, cards` | Unsafe data-reader warning is visible on the authored card. |
| `cards-place` | `cards` | Thread reading position survives incoming lines. |
| `cards-notes` | `cards, answers` | Notes on parts and selected words queue as one reply. |
| `cards-diagram` | `html` | Map opens live in a cover; touching its drawing scrolls the card. |
| `cards-secret` | `protected` | Masked phone entry and exact secret request acceptance. |
| `cards-secret-bring` | `protected, layout` | Bring flow over keyboard and iPad keyboard navigation. |
| `cards-drafts` | `answers` | Card answer, words and notes update as a draft across the phone and another screen through the paired computer, survive restart, and reconcile when the phone returns in reach. |
| `cards-run` | `answers, tasks` | Run-card row choices stay with their row and send to each row’s own card. |
| `cards-reads` | `html, cards` | Declared live reads work while open and stop when ended. |
| `keyboard-pinned` | `layout, messaging, cards` | Message box and card reply remain usable with keyboard shown on phone/iPad. |
| `keyboard-scrolling` | `layout, cards` | Scrolling card remains usable with keyboard and iPad layout. |
| `keyboard-ways-out` | `layout, messaging` | Every keyboard dismissal route works. |
| `body-field` | `layout, html` | Embedded body field stays visible and editable with keyboard. |
| `card-questions` | `answers` | Decision question stepper works by tap and key. |
| `google` | `google` | Google setup/sign-in/out uses a fake home-owned client. |
| `settings-pages` | `settings` | Settings values, editable boundaries and keyboard paths. |
| `languages` | `language, layout` | Catalog languages, Arabic RTL and keyboard access. |
| `sample` | `sample` | Real sample cards, messages, tasks and Activity without identity, pairing or widget persistence. |
| `panels` | `panels, html` | Panel controls/cards/tasks use shared authority and declared reads. |
| `fold` | `layout` | Closed/open fold postures, turns, split surfaces and layout stability. |
| `take-over` | `takeover, protected` | Takeover requires fresh local authentication and follows the accepted home. |
| `push` | `push` | The simulator journey checks registration, a generic stand-in-relay alert and its tap back to the app; it does not run the notification extension or prove sealed-content decryption. |
| `homes` | `homes, push` | Selected home label, switching, leave and alerts from a non-selected home. |
| `weak-link` | `trust, view` | Slow/cut links, catch-up, removal ordering, no replayed mutation. |
| `sent-rows` | `media` | Sent pictures/files render and open at the correct bounded size. |
| `cards-carried` | `answers, media` | Choice carries photo/note to the host and history; refusal restores draft. |
| `talk-compose` | `messaging, media, layout` | Compose/send and photo picker on iPhone/iPad; no voice service. |
| `rest` | `cards, tasks, settings, protected, layout` | Remaining app-hosted behavior; iPad photo picker, enrolled approval and overlay checks. |

## Known differences and change control

The INA-7 snapshot is no longer a complete inventory: current iOS source and journey parts include expanded protected flows, live card reads, carried answers, withdrawal/revision behavior, a foldable Duo, keyboard and language coverage, and eight task-list update parts (`task-updates-bottom`, `task-updates-middle`, `task-updates-finish`, `task-updates-start`, `task-updates-finish-middle`, `task-updates-open-done`, `task-updates-short`, `task-updates-finish-short`) that were added after the snapshot.
This ledger uses current maintained source paths where they exist and retains the snapshot's trust, view-only, no-central-service and invited-tester boundaries.
The snapshot's protocol and view-floor values are not repeated as current constants here; Android work must consume the current generated contract and compatibility rules rather than hard-code historical values.
No Android project, Android test, selected Android dependency/provider, verified Android platform matrix, or Android runtime behavior is claimed by this ledger.
A future parity claim requires one checked version to pass every applicable row, preserve host/iOS behavior, and name any platform-specific difference for a decision before calling the result full parity.
