# Merchant walkthrough

The React dashboard controls one selected store per session. The demo uses only synthetic identities and a local database. Demo actions change that database. A local connection does not sign in to ChatGPT, Claude or a real store. All approval decisions go through authenticated Admin routes. An MCP client cannot approve its own change.

## Try the owner and reviewer flow

1. Start the service in demo mode and open [AI connections](http://127.0.0.1:4317/). If you set a different port, use the server's printed address.
2. Select **Maya Rahman** under **ABC Store**. Choose **Connect demo app**. The **Connect app** dialog also shows the local MCP address for testing with a compatible local client.
3. Choose **Price change**, then **Review**. Compare the current and proposed amounts and SKU. Choose **Approve change**, then **Confirm and apply**. The local catalog now reflects this decision. Choose **Reject** instead to leave it unchanged.
4. Open **Permissions**, then **Edit access** for **Rakib Hasan**. Enable AI access and designate him as a Liquid reviewer. The form selects the required read, theme draft and code permissions. Save.
5. Return to **Overview** and choose **Theme change**. Inspect the changed files and preview. Maya cannot approve this publication until a different person reviews the Liquid.
6. Sign out with the arrow at the bottom of the sidebar. On mobile, open the menu first. Sign in as **Rakib Hasan**, open **Code reviews**, choose **Review**, and inspect the current and proposed source files. Mark the review complete and choose **Approve code**. This records a code review only.
7. Sign out, sign in as Maya, open the reviewed request and approve publication. **Restore previous theme** becomes available when source history exists. A restoration creates a new approval request. Changed Liquid needs the same independent review.
8. Check **Activity** and **Approvals** for the results. Use **Refresh** to load changes submitted from a second session. Under **Connections**, confirm **Disconnect** to revoke the app and invalidate unresolved requests.
9. Sign in as **Nora Islam** to inspect the separate Northstar sample store. Its connections, requests and activity are independent.

## What the controls mean

- Owners manage staff access. Enabling a delegated approval area also grants permission to read and propose changes in that area. Removing a delegation preserves the operational permissions unless the owner removes those too.
- Enabling a code reviewer grants theme read, draft and code access. Removing the reviewer designation leaves those operational permissions selected. Uncheck the corresponding actions to revoke them.
- Staff access and approval authorizations are checked again by the server. Scope reductions may disconnect an existing app. New permissions require new app consent.
- A code-review request also counts as a pending approval. A reviewer cannot approve publication of the revision they reviewed.
- A preview link opens the current theme in a separate browser tab. The proposed file changes in the review are a saved snapshot. A change to the underlying revision invalidates the request.
- If a connection fails during an update, inspect Activity and refresh the view before retrying. A lost response does not establish whether the server committed the change.
- Graph mode uses the platform sign-in integration and read-only tools. There are no demo identities, sample actions, simulated approvals or staff editors in Graph mode.

## Browser regression check

After a full build with Chromium installed, run **node --test tests/admin.test.mjs** from this project. It starts a temporary server on loopback and uses an in-memory PostgreSQL instance. The test checks owner and staff access, separate code review, theme publication and restoration, price approval, revocation, the second store, mobile navigation and serious or critical accessibility findings on the overview. Set **ADMIN_TEST_SHOTS** to **1** for optional screenshots under the system temporary directory, named **soppiya_admin_*.png**. These exercise the local demonstration only.
