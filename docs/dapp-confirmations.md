# dApp confirmation policy

An approval is valid for 60 seconds from creation. This gives users time to
review the amount, destination and other transaction details. The popup counts
down to an automatic denial at 58 seconds, leaving two seconds to deliver that
response to the background worker. The worker enforces the 60-second deadline
even if the browser delayed a timer or restarted the worker.

Switching away from an action confirmation dismisses it without an answer.
Chrome's host-permission and passkey dialogs can temporarily take focus after
the user clicks Approve. The original deadline still applies while those
dialogs are open. Site connection prompts use their own consent flow.

The wallet permits one outstanding action confirmation from browser dApps at a
time, at most four per site origin in 30 seconds and at most eight across all
sites in that period. A dApp receives `CONFIRMATION_RATE_LIMITED` when it reaches
one of these limits. The limit applies only when the wallet needs to display
a confirmation. Standing consent and payment allowances follow their usual
approval rules.

## NWC spending allowances

For Nostr Wallet Connect (NIP-47) connections with a configured spending
allowance, promptless automatic payment applies only to `pay_invoice` on the
native Spark adapter, where the wallet can enforce a `maxFeeSats` routing-fee
cap and refund the unused cap once the payment settles. `pay_keysend`, and
`pay_invoice` on every other adapter (including RLN, external NWC/LND, and
Arkade), always prompt for approval regardless of the allowance. When the
remaining allowance covers the invoice amount but leaves no routing-fee
headroom, the request also falls back to the approval prompt.
