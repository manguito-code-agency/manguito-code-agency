---
name: mca-accessibility
description: Audit a screen or component for accessibility on mobile and web against WCAG 2.2 AA. Any stack. Reports findings by severity with the fix for each.
---

# Accessibility

## When to use

Before shipping UI, when a change adds or alters a screen, form, control or media, or when asked to check or improve accessibility.

## Steps

1. Read the target's code and the repo's own design tokens and component library. Reuse its accessible components before proposing new ones.
2. Check each group and note pass, fail or not applicable:
   - **Names and roles:** every interactive element has an accessible name, role and state (selected, disabled, expanded, checked). Icon-only controls are labeled. Web: semantic elements first, ARIA only to fill gaps.
     - Mobile: React Native and Expo `accessibilityLabel`, `accessibilityRole` and `accessibilityState`; iOS label, value and traits; Android content description, role and state description.
   - **Touch and pointer targets:** at least 24 x 24 CSS px, or enough spacing around a smaller one (2.5.8 Target Size (Minimum)). On mobile follow the platform size, which is larger.
     - Mobile: React Native and Expo minimum sizes or `hitSlop`; iOS 44 x 44 pt; Android 48 x 48 dp.
   - **Dragging:** whatever works by dragging also works with single taps or clicks, unless dragging is essential (2.5.7 Dragging Movements).
     - Mobile: give sliders, reorder lists and swipe actions visible buttons or a menu; React Native `accessibilityActions`, iOS custom actions and Android accessibility actions serve screen readers but do not replace the tap alternative.
   - **Contrast:** text 4.5:1 (3:1 for large text), icons and control borders 3:1, in light and dark themes and in error states.
     - Mobile: React Native and Expo theme tokens in both color schemes; iOS with Increase Contrast; Android with high contrast text.
   - **Color alone:** no state, error or status shown by color only.
     - Mobile: add text or an icon, and expose the state through React Native `accessibilityState`, iOS traits or Android state description.
   - **Text scaling:** layouts hold at 200 percent font scale with no clipped or overlapping text; no fixed heights on text containers. Web: reflow at 320 px width.
     - Mobile: React Native and Expo keep `allowFontScaling` on; iOS Dynamic Type up to the accessibility sizes; Android text in sp at the largest font size.
   - **Focus and order:** logical reading and focus order, a visible focus indicator, no keyboard trap, focus moves into opened sheets and dialogs and returns on close. Sticky headers, footers and banners never hide the focused element entirely (2.4.11 Focus Not Obscured (Minimum)).
     - Mobile: React Native `accessibilityViewIsModal` and `importantForAccessibility`; iOS VoiceOver swipe order and modal views; Android traversal order with the background hidden from TalkBack.
   - **Forms:** visible labels, errors announced and tied to their field, correct input types and autofill hints. Information already given in the same process is filled in or offered for selection (3.3.7 Redundant Entry).
     - Mobile: React Native and Expo `autoComplete`, `textContentType` and `keyboardType`; iOS content types; Android autofill hints.
   - **Sign-in:** no step depends on remembering, transcribing or solving something unless another method or a helping mechanism exists; allow paste and password managers (3.3.8 Accessible Authentication (Minimum)).
     - Mobile: React Native one-time code and password `autoComplete` values; iOS Password AutoFill or passkeys; Android Credential Manager or biometrics.
   - **Help:** contact details, chat and self-help links repeated across pages keep the same relative order (3.2.6 Consistent Help).
     - Mobile: the same entry point in the same place on every screen that offers it, in React Native, iOS and Android layouts.
   - **Media and motion:** text alternatives for informative images, captions where audio matters, reduced motion honored, nothing flashing more than three times a second.
     - Mobile: React Native `AccessibilityInfo.isReduceMotionEnabled` or Reanimated `useReducedMotion`; iOS Reduce Motion; Android Remove animations.
   - **Announcements:** loading, success and error changes are announced to screen readers.
     - Mobile: React Native `AccessibilityInfo.announceForAccessibility` or `accessibilityLiveRegion` (Android); iOS announcement notifications; Android live regions.
3. Run the automated tools through a checker role: a Lighthouse or axe audit for web pages, or the platform's scanner for apps. They catch only part of the failures: a passing score is not conformance.
4. Where possible confirm on the running app with a screen reader (TalkBack, VoiceOver, or a browser accessibility tree) through a checker role; list what needs a real device.
5. Report findings ranked: blocker (fails AA and stops a task), should fix, nice to have. Each names the element, the criterion and the fix.

## Rules

- Read-only unless the brief asks for the fixes. Fixes go to a builder with the findings as the brief.
- Cite the WCAG 2.2 success criterion number for each failure. AA includes the Level A criteria.
