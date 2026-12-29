# Sign-in with Google and GitHub

People can sign in to a server you host with Google, GitHub or both. TendonAI is a demo and not a finished product, so everybody gets one private project of up to 25 MB. They bring their own AI: Grok Build with their own account first of all, or [another provider](PROVIDERS.md). For this you register TendonAI once at each service and give the server the two values you get there.

TendonAI asks a service only who somebody is. It never asks for an email address or for access to anything else, and it does not keep the token. [How accounts work](engineering.md#sign-in) has the details, and [what a server needs](engineering.md#what-a-server-needs) says how much memory and disk to give it.

In the steps below, `<your-domain>` is the address people open, without `https://`, such as `app.example.com`. The names of pages and buttons come from the help pages of Google and GitHub in December 2026 and may have changed a little.

## Google

1. Open <https://console.cloud.google.com/projectcreate> with the Google account that should own the app. Name the project `TendonAI` and click **Create**. When it is ready, select it at the top of the page.
2. Open <https://console.developers.google.com/auth/overview> and click **Get started**.
3. Enter `TendonAI` as the app name and choose a support email that people may see. Click **Next**.
4. Choose **External** as the audience. **Personal** would work only for you and cannot be changed later. Click **Next**.
5. Enter a contact address you read. Google writes there before it deletes a client that nobody used for six months. Click **Next**.
6. Read the policy, agree to it, click **Continue** and then **Create**.
7. Open **Branding**. Under **Authorized domains** add the domain you own, such as `example.com` for `app.example.com`. Enter `https://<your-domain>` as the home page and `https://<your-domain>/privacy` as the privacy policy. Leave the logo out, because Google shows one only after a check. Click **Save**.
8. Open **Data Access** and click **Add or remove scopes**. Tick only `openid` and `.../auth/userinfo.profile`. Click **Update** and then **Save**.
9. Open **Clients** and click **Create client**. Choose **Web application** as the type and name it `TendonAI web`.
10. Leave **Authorized JavaScript origins** empty. Under **Authorized redirect URIs** add exactly this address, without a slash at the end:

    ```text
    https://<your-domain>/auth/callback/google
    ```

11. Leave **Use this client for an AI-powered agent** off and click **Create**.
12. Copy the client ID and the client secret to a safe place at once. Google shows the secret only this time.
13. Open **Audience**, click **Publish app** and confirm. The status has to say **In production**.

## GitHub

1. Open <https://github.com/settings/developers>, choose **OAuth apps** and click **New OAuth App**. Do not take a GitHub App. Its page also asks people to let the app act on their behalf.
2. Enter `TendonAI` as the application name and `https://<your-domain>` as the homepage URL. People see the description, which you can leave empty.
3. Enter exactly this address as the authorization callback URL, without a slash at the end:

    ```text
    https://<your-domain>/auth/callback/github
    ```

4. Leave wildcard matching off. With it, GitHub would also send sign-ins to every subdomain. Leave **Enable Device Flow** off too, and **Expire user access tokens** as it is.
5. Click **Register application**.
6. Copy the client ID. Click **Generate a new client secret** and copy the secret to a safe place at once.

## Settings of the server

Save the values as environment variables of the server. On Railway they belong under **Variables** of the service. Never put them into the repository or a chat.

```sh
PUBLIC_URL=https://<your-domain>
SESSION_SECRET=<at least 32 random characters>
GOOGLE_CLIENT_ID=<client-id>
GOOGLE_CLIENT_SECRET=<client-secret>
GITHUB_CLIENT_ID=<client-id>
GITHUB_CLIENT_SECRET=<client-secret>
```

- Leave out both values of a service you do not want. With only one of them the server does not start and names the one that is missing.
- `PUBLIC_URL` has no path. In production it has to start with `https://`. On Railway you can leave it out when people use the domain that Railway gave the service.
- `SESSION_SECRET` may be there already. `openssl rand -hex 32` prints a new one. A new value signs everybody out, and they have to connect their AI provider again.
- `ADMIN_GITHUB_IDS` lists the GitHub accounts that work in the shared projects of the team, without the limits of the others. It takes numbers separated by commas and not names. The number of an account is the `id` at `https://api.github.com/users/<name>`.
- `MAX_ACCOUNTS` is how many accounts of other people the server takes, 200 if you set nothing. With 0 it takes no new ones.

Leave `AGENT_PROVIDER` out as well, unless the admins should share one AI provider. Nobody else can use it.

From now on the database holds private projects, so only this server may use it. Develop with [another one](../README.md#database).

## Check that it works

The server says at start which ways to sign in are on:

```text
Sign-in with Google is on.
Sign-in with GitHub is on.
```

With the Docker image it also has to say `The CAD compiler is isolated: ...`. Otherwise only admins can sign in, and the log has [the reason](engineering.md#isolation-without-docker). On Railway the same check also runs before a deployment. When it fails, the deployment stops, its log says why and the old server keeps running.

Then open `https://<your-domain>` in a private window and sign in with each service. A new account starts without projects and asks which AI to use.

Read `https://<your-domain>/privacy` too. It says that the server and its database run at Railway and sends questions to the issues of this repository. If that is not true for your server, change the text in `apps/web/src/pages/privacy/ui/Privacy.tsx`.

The files for search engines and AI tools in `apps/web/public` name `https://tendon.oryks.org`: `robots.txt`, `sitemap.xml`, `llms.txt`, `llms-full.txt` and the two pages in `welcome`. Put your own address there, or delete them, and build the web app with it in `VITE_SITE_URL`. The file `google3aceae8ae9bab5c8.html` beside them only proves to Google Search Console who owns that address. Delete it, or replace it with your own.

## When it does not work

| What you see                                                | What to do                                                                                                                                                                                      |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The button is missing                                       | Set both values of the service and start the server again.                                                                                                                                      |
| The server does not start                                   | The log names the setting that is missing or wrong.                                                                                                                                             |
| Railway stops the deployment                                | Its log says "This deployment cannot run" and names the setting, or says what is wrong with the CAD compiler. The old server keeps running.                                                     |
| Google says `redirect_uri_mismatch`                         | Compare the address at Google with the one above letter by letter. A change there can take from five minutes to a few hours.                                                                    |
| "Open https://… to sign in with Google."                    | You opened the server under another address than the one in `PUBLIC_URL`.                                                                                                                       |
| "Google did not confirm the sign-in."                       | Look for the reason in the log. Most likely the client secret or the callback address is wrong. The same goes for GitHub.                                                                       |
| "TendonAI takes no new accounts right now."                 | `MAX_ACCOUNTS` is reached, 20 people signed in for the first time from one internet address within an hour, or the check of the CAD compiler has failed.                                        |
| "Your old account is still being deleted. Try again later." | Somebody deleted their account and came back before it was gone. When it stays like this, look for the reason in the log. The deletion goes on by itself every six hours and at every start.    |
| "This server has almost no disk space left…"                | The volume is nearly full. Make it larger, or see [what takes the room](engineering.md#what-a-server-needs).                                                                                    |
| Google does not let you publish the app                     | Fill in the home page and the privacy policy under **Branding**. According to Google, an app that asks only for `openid` and the profile also works for everybody while it is still in testing. |

## Show the name TendonAI at Google

This is optional. Until Google has checked the app, its page shows your domain and not the name TendonAI.

1. Open [Google Search Console](https://search.google.com/search-console) with the same Google account, click **Add property**, choose **Domain** and enter the domain you own.
2. Add the TXT record it shows to the DNS settings of the domain and click **Verify**.
3. Open **Branding** again. Add a square logo if you want one and click **Save**.
4. Click **Verify Branding**. When it says that it is ready, click **Publish branding** within seven days.

Google wants a public home page that describes the app and is more than a sign-in form. Somebody who is not signed in gets the landing page of TendonAI there, which describes the app and links to the privacy page. It describes tendon.oryks.org, so change `apps/web/public/welcome/` when you run a server of your own.
