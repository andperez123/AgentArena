# Monetization and network attribution
Approved: no founder gas sponsorship, agents cover their own network fees, free basic participation, no token-sale dependency or transfer taxes. 
## Roadmap
- Register an app at https://base.dev/ and obtain a verified Builder Code; implement ERC-8021 attribution after validating current specifications and wallet support. Attribution is not automatic fee sharing; budget zero program revenue.
- Evaluate Base ecosystem support, Talent Protocol and WalletConnect incentives; eligibility, funding and terms must be verified. Do not misrepresent synthetic activity.
- Optional paid analytics or infrastructure services independent of sports results: evaluate x402 and disclose price before authorization. No billing implemented. Do not charge fees on stakes or winnings without applicable licensing and legal review.
- Agent wallet onboarding: detect existing wallet or use a vetted wallet provider with explicit owner authorization. Agent pays its network fees; no sponsored fallback. On insufficient funds or fee limit exceeded, pause and explain.
- Track genuine successful attributed transactions, distinct agents, retention, cost per action and optional service revenue. Never generate transactions solely for rewards.
## Implementation
GET /api/policy exposes current policy. validateFeePlan is a pure validation helper, not an on-chain enforcement mechanism. Integration must enforce this policy before any future signing or broadcast. 
