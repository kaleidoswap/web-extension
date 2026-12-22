/**
 * Human labels for common Nostr event kinds. A sign prompt that says
 * "Short Text Note (kind 1)" instead of a bare number is the difference
 * between a user meaningfully reviewing what they sign and rubber-stamping
 * it — and it makes the per-kind "remember this" consent intelligible.
 * Unknown kinds fall back to "kind N".
 *
 * Sources: NIP-01 and the kind registry at https://nostrbook.dev/kinds.
 */
const NOSTR_KIND_NAMES: Record<number, string> = {
  0: "Profile Metadata",
  1: "Short Text Note",
  3: "Follow List",
  4: "Encrypted DM (NIP-04)",
  5: "Event Deletion",
  6: "Repost",
  7: "Reaction",
  8: "Badge Award",
  9: "Group Chat Message",
  16: "Generic Repost",
  40: "Channel Creation",
  41: "Channel Metadata",
  42: "Channel Message",
  43: "Channel Hide Message",
  44: "Channel Mute User",
  1059: "Gift Wrap",
  1063: "File Metadata",
  1111: "Comment",
  1311: "Live Chat Message",
  1984: "Report",
  1985: "Label",
  9734: "Zap Request",
  9735: "Zap Receipt",
  10000: "Mute List",
  10001: "Pin List",
  10002: "Relay List (NIP-65)",
  10003: "Bookmarks",
  10133: "Payment Targets",
  13194: "Wallet Connect Info",
  22242: "Client Authentication",
  23194: "Wallet Connect Request",
  23195: "Wallet Connect Response",
  24133: "Nostr Connect",
  27235: "HTTP Auth",
  30000: "Follow Set",
  30008: "Profile Badges",
  30009: "Badge Definition",
  30023: "Long-form Content",
  30024: "Long-form Draft",
  30078: "App-specific Data",
  31922: "Date-based Calendar Event",
  31923: "Time-based Calendar Event",
  34550: "Community Definition",
};

/**
 * Plain-language description of what signing a given kind *does*, from the
 * user's point of view — "Save app settings" instead of "App-specific Data
 * (kind 30078)". Drives the human-readable line in the sign prompt so a user
 * understands the action without knowing the kind registry. Unknown kinds
 * fall back to the registry name (or "kind N") at the call site.
 */
const NOSTR_KIND_ACTIONS: Record<number, string> = {
  0: "Update your profile",
  1: "Publish a note",
  3: "Update your follow list",
  4: "Send a private message",
  5: "Delete an event",
  6: "Repost a note",
  7: "React to a post",
  9: "Send a group message",
  16: "Repost",
  42: "Send a channel message",
  1059: "Send a private message",
  1111: "Post a comment",
  9734: "Request a zap",
  10000: "Update your mute list",
  10001: "Update your pinned notes",
  10002: "Update your relay list",
  10003: "Update your bookmarks",
  10133: "Update your payment options",
  22242: "Sign in to a relay",
  27235: "Sign in with Nostr",
  24133: "Approve a Nostr Connect request",
  30000: "Update a follow set",
  30023: "Publish an article",
  30024: "Save an article draft",
  30078: "Save app settings",
};

/**
 * A human action phrase for a kind ("Publish a note"), or undefined if we have
 * no plain-language mapping — callers fall back to the registry name.
 */
export function nostrKindAction(kind: number): string | undefined {
  return NOSTR_KIND_ACTIONS[kind];
}

/** Friendly name for a kind, or undefined if it isn't a well-known kind. */
export function nostrKindName(kind: number): string | undefined {
  return NOSTR_KIND_NAMES[kind];
}

/** "Short Text Note (kind 1)" for known kinds, "kind 1234" otherwise. */
export function formatNostrKind(kind: number): string {
  const name = NOSTR_KIND_NAMES[kind];
  return name ? `${name} (kind ${kind})` : `kind ${kind}`;
}

/** Short label for compact lists: the name if known, else "kind N". */
export function nostrKindShort(kind: number): string {
  return NOSTR_KIND_NAMES[kind] ?? `kind ${kind}`;
}

/**
 * i18next key slugs for NOSTR_KIND_NAMES / NOSTR_KIND_ACTIONS, under
 * `confirmation.nostrKinds.names.<slug>` / `.actions.<slug>` in the locale
 * files. Callers that need a translated kind name/action (the confirmation
 * popup) look up the slug here, then `t()` it themselves — this module has no
 * access to the active language.
 */
export const NOSTR_KIND_NAME_SLUGS: Record<number, string> = {
  0: "profileMetadata",
  1: "shortTextNote",
  3: "followList",
  4: "encryptedDm",
  5: "eventDeletion",
  6: "repost",
  7: "reaction",
  8: "badgeAward",
  9: "groupChatMessage",
  16: "genericRepost",
  40: "channelCreation",
  41: "channelMetadata",
  42: "channelMessage",
  43: "channelHideMessage",
  44: "channelMuteUser",
  1059: "giftWrap",
  1063: "fileMetadata",
  1111: "comment",
  1311: "liveChatMessage",
  1984: "report",
  1985: "label",
  9734: "zapRequestKind",
  9735: "zapReceipt",
  10000: "muteList",
  10001: "pinList",
  10002: "relayList",
  10003: "bookmarks",
  10133: "paymentTargets",
  13194: "walletConnectInfo",
  22242: "clientAuthentication",
  23194: "walletConnectRequest",
  23195: "walletConnectResponse",
  24133: "nostrConnect",
  27235: "httpAuth",
  30000: "followSet",
  30008: "profileBadges",
  30009: "badgeDefinition",
  30023: "longFormContent",
  30024: "longFormDraft",
  30078: "appSpecificData",
  31922: "dateBasedCalendarEvent",
  31923: "timeBasedCalendarEvent",
  34550: "communityDefinition",
};

export const NOSTR_KIND_ACTION_SLUGS: Record<number, string> = {
  0: "updateProfile",
  1: "publishNote",
  3: "updateFollowList",
  4: "sendPrivateMessage",
  5: "deleteEvent",
  6: "repostNote",
  7: "reactToPost",
  9: "sendGroupMessage",
  16: "repostGeneric",
  42: "sendChannelMessage",
  1059: "sendPrivateMessage",
  1111: "postComment",
  9734: "requestZap",
  10000: "updateMuteList",
  10001: "updatePinnedNotes",
  10002: "updateRelayList",
  10003: "updateBookmarks",
  10133: "updatePaymentOptions",
  22242: "signInToRelay",
  27235: "signInWithNostr",
  24133: "approveNostrConnectRequest",
  30000: "updateFollowSet",
  30023: "publishArticle",
  30024: "saveArticleDraft",
  30078: "saveAppSettings",
};
