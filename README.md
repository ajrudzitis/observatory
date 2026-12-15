# Observatory

Observatory measures a satellite internet path from a Raspberry Pi to an EC2 listener. A static dashboard shows link status, availability, RTT percentiles, observation coverage, and interruptions. It uses no provider-specific API.

- **Listener** runs on a NixOS x86-64 `t3.micro`. CDK provisions it, an Elastic IP, `probe.<zone>:8443` in Route 53, S3, and CloudFront. The instance uses standard CPU credits and requires IMDSv2.
- **Agent** is a single Go binary. It keeps an authenticated TLS connection open and sends one ping per second. The default reply deadline is 850 ms. When a probe fails, the agent starts reconnecting immediately, with a 3-second deadline per dial and 200 ms to 1 second between attempts.
- **Dashboard** is buildless HTML, CSS, and JavaScript. It reads hourly JSON logs and a 15-second listener heartbeat through CloudFront at `https://<zone>`. The S3 buckets are private. The dashboard and the telemetry it serves are public.

The agent times the established connection with a monotonic clock. Each completed minute is written to the Pi's state directory and sent over a separate TLS connection. The listener acknowledges an upload after the S3 write, and retries preserve already recorded seconds. The Pi retains up to seven days of pending reports and S3 retains 90 days of history. A sudden Pi power loss can leave the current minute incomplete.

Availability is the share of **observed** probes that received a reply. Coverage shows what share of the selected window was observed. Missing data can indicate an inactive agent or a pending upload. A failed probe measures the entire path, including the Pi, its local network, the WAN, and the listener. A silent link with a fresh listener heartbeat is visible during an outage, and its measurements arrive when the agent reconnects.

## Local preview

Run from the repo root with the Go, OpenSSL, jq, and Python tools in the Nix dev shell.

```sh
nix develop
python3 -m http.server 8080 --bind 127.0.0.1 --directory web
```

Open [the demo](http://127.0.0.1:8080/?demo=1) for simulated data, or run the full pipeline locally. In one terminal, create the credentials and start the listener.

```sh
mkdir -p .local/site
cp web/* .local/site/
./scripts/make-credentials .local/test-pki localhost
go run ./cmd/listener --listen 127.0.0.1:8443 \
  --secret-file .local/test-pki/listener.json --output-dir .local/site
```

In two more terminals, run the agent and serve the dashboard with live telemetry.

```sh
go run ./cmd/agent --endpoint localhost:8443 --ca-file .local/test-pki/ca.pem \
  --token-file .local/test-pki/token --state-dir .local/test-probe
```

```sh
python3 -m http.server 8080 --bind 127.0.0.1 --directory .local/site
```

Use one server on port 8080 at a time. The first history file appears when the agent closes its first minute, and the heartbeat updates every 15 seconds.

## Deploy to AWS

Use a delegated public Route 53 hosted zone in your deployment account, and run the commands in the Nix dev shell. With `ZONE_NAME=monitor.example.com`, the dashboard is at `https://monitor.example.com` and the listener is at `probe.monitor.example.com:8443`. Build the AMI on x86-64 Linux. It uses the same NixOS Amazon image module as the appliances in `../infra-pantry`.

From the Observatory repo root, run `nix develop` to enter the shell with the AWS CLI, CDK CLI, Node.js, and npm.

1. Set your AWS profile, Region, hosted zone, and a name for the listener's SSM parameter.

   ```sh
   export AWS_PROFILE=my-aws-profile AWS_REGION=us-west-2
   export AWS_DEFAULT_REGION="$AWS_REGION"
   export ZONE_NAME=monitor.example.com HOSTED_ZONE_ID=Z0123456789
   export SECRET_PARAMETER=/observatory/listener
   ```

2. Generate the private CA, a one-year TLS leaf, and a random agent token. Store the listener JSON in a standard SSM SecureString. The CA has no service fee.

   ```sh
   export OBSERVATORY_PKI="${XDG_DATA_HOME:-$HOME/.local/share}/observatory/pki"
   ./scripts/make-credentials "$OBSERVATORY_PKI" "probe.$ZONE_NAME"
   aws ssm put-parameter --name "$SECRET_PARAMETER" --type SecureString \
     --tier Standard --value "file://$OBSERVATORY_PKI/listener.json"
   ```

   Keep the CA signing key and listener JSON in a private directory outside the project. The CA signing key is used only on the machine that issues certificates. To renew the leaf, run the same script using the same directory and DNS name and repeat `put-parameter` with `--overwrite`. The listener reloads credentials every five minutes. The script preserves the CA and token, so renewal requires no Pi configuration change.

3. Build the NixOS EC2 image. The uploader needs a private staging bucket in the same Region and a `vmimport` service role with access to it. The run ID lets retries reuse the same upload, and different builds produce different AMI IDs. [NixOS AMI uploader](https://github.com/NixOS/amis#can-i-use-this-to-upload-custom-amis) · [AWS VM Import service role](https://docs.aws.amazon.com/vm-import/latest/userguide/required-permissions.html)

   ```sh
   nix build .#amazon-image -o result-ami
   jq '{system, boot_mode, logical_bytes}' result-ami/nix-support/image-info.json
   image_run_id=$(basename "$(readlink -f result-ami)" | cut -d- -f1)
   mkdir -p .local
   nix run github:NixOS/amis#upload-ami -- --prefix observatory/ \
     --run-id "$image_run_id" --s3-bucket YOUR_PRIVATE_STAGING_BUCKET \
     --image-info result-ami/nix-support/image-info.json > .local/ami-ids.json
   AMI_ID=$(jq -er --arg region "$AWS_REGION" '.[$region]' .local/ami-ids.json)
   export AMI_ID
   ```

4. Install CDK dependencies and deploy both stacks. The bootstrap command detects both Regions from the app. `ObservatoryCertificate` requests and DNS-validates the public dashboard certificate in `us-east-1`. `Observatory` runs in the selected Region and creates the hosted-zone root's IPv4 and IPv6 aliases to CloudFront. It outputs `ProbeEndpoint`, `Dashboard`, and `TelemetryBucket`. [CloudFront certificate requirements](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/cnames-and-https-requirements.html)

   ```sh
   cd infra
   npm ci
   cdk --version
   cdk bootstrap -c ami="$AMI_ID" -c zoneName="$ZONE_NAME" \
     -c hostedZoneId="$HOSTED_ZONE_ID" -c secretParameter="$SECRET_PARAMETER"
   cdk deploy --all -c ami="$AMI_ID" -c zoneName="$ZONE_NAME" \
     -c hostedZoneId="$HOSTED_ZONE_ID" -c secretParameter="$SECRET_PARAMETER"
   ```

   The dev shell provides the bundled AWS CDK CLI, including its bootstrap template. If you opened the shell before updating Observatory, re-enter it with `nix develop` from the repo root. To run the CLI through npm, use `npm exec --yes --package=aws-cdk@2.1135.0 -- cdk` in place of `cdk` in the commands above. [npm exec reference](https://docs.npmjs.com/cli/v11/commands/npm-exec/)

   Check that the dashboard shows a fresh listener heartbeat before starting the Pi. When replacing the AMI, use the new ID with the same stack and context. CDK retains the Elastic IP and S3 telemetry bucket during instance replacement.

5. [Install the agent on the on-premises NixOS host](#install-the-agent-on-nixos).

## Install the agent on NixOS

Use the host's NixOS system configuration to run the agent at boot, even before anyone logs in. The example assumes a 64-bit Raspberry Pi. [NixOS system configuration](https://nixos.org/manual/nixos/stable/)

### Using `/etc/nixos/configuration.nix`

Create `/etc/nixos/observatory-agent.nix` with the following contents. Set the Git URL and full commit SHA to a revision containing `nix/agent.nix`, and use your CDK `ProbeEndpoint` output as the endpoint. [Nix Git fetcher](https://nix.dev/manual/nix/stable/language/builtins.html#builtins-fetchGit)

```nix
let
  observatory = builtins.fetchGit {
    url = "https://git.example.com/you/observatory.git";
    rev = "REPLACE_WITH_FULL_COMMIT_SHA";
  };
in
{
  imports = [ "${observatory}/nix/agent.nix" ];

  services.observatory-agent = {
    enable = true;
    endpoint = "probe.monitor.example.com:8443";
  };
}
```

In `/etc/nixos/configuration.nix`, add `./observatory-agent.nix` to your existing `imports` list alongside the hardware and any other modules.

```nix
imports = [
  ./hardware-configuration.nix
  ./observatory-agent.nix
];
```

### Install the credentials and start the service

Copy `ca.pem` and `token` from the deployment credentials to a directory outside the host's configuration repo, then install them with these permissions. Systemd passes the root-only token to the agent as a service credential and creates `/var/lib/observatory` for pending reports. The reports survive service restarts and reboots. [systemd service credentials and directories](https://www.freedesktop.org/software/systemd/man/latest/systemd.exec.html)

```sh
sudo install -d -m 0755 /etc/observatory
sudo install -o root -g root -m 0644 /path/to/credentials/ca.pem /etc/observatory/ca.pem
sudo install -o root -g root -m 0600 /path/to/credentials/token /etc/observatory/token
```

Rebuild to install and start the service. Route the host's egress through the satellite link.

```sh
sudo nixos-rebuild switch
systemctl status observatory-agent.service
sudo journalctl -u observatory-agent.service -f
```

To update the agent when using `configuration.nix` directly, change the commit SHA in `observatory-agent.nix` and repeat the rebuild.

### Hosts that already use a flake

Add `observatory.url = "git+https://git.example.com/you/observatory.git";` to your host flake's `inputs`, and make `observatory` available in the `outputs` arguments. Add the following two entries to the existing host's `nixosSystem.modules` list.

```nix
observatory.nixosModules.agent
{
  services.observatory-agent = {
    enable = true;
    endpoint = "probe.monitor.example.com:8443";
  };
}
```

Install the credentials as described above. From the host's flake directory run `nix flake lock` and `sudo nixos-rebuild switch --flake .#pi`, using your host's configuration name in place of `pi`. To update later, run `nix flake update observatory` and rebuild. [Nix flake references](https://nix.dev/manual/nix/latest/command-ref/new-cli/nix3-flake.html)

### Run the agent manually

Use `nix build .#agent` on 64-bit NixOS or cross-compile from the dev shell.

```sh
CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build -trimpath -ldflags='-s -w' \
  -o bin/observatory-agent ./cmd/agent
```

For 32-bit Raspberry Pi OS use `GOARCH=arm GOARM=7`, or `GOARM=6` for a Pi 1 or original Zero. Copy the binary, `ca.pem`, and `token` to the Pi. Set the token file to mode 0600 and use a persistent writable state directory.

```sh
observatory-agent --endpoint probe.monitor.example.com:8443 \
  --ca-file /path/to/ca.pem --token-file /path/to/token \
  --state-dir /var/lib/observatory
```

The agent accepts SIGTERM, saves its current minute on graceful exit, and resumes uploads using the same state directory.

## Telemetry format

`telemetry/status.json` contains `version`, `publishedAt`, and `lastSeen` as UTC epoch seconds, with `lastSeen` set to zero until the first authenticated ping. The listener's timestamp indicates when it saw a probe. The Pi's history records when a reply actually arrived.

`telemetry/hours/YYYY/MM/DD/HH.json` contains `version`, the UTC hour `at`, and a sorted array of minute records. Each minute has an epoch-second `at` and 60 samples indexed by second. Positive values are RTT in microseconds, `-1` is a failed probe, and `0` is unobserved. Conditional S3 writes preserve concurrent hour updates.

Run `go test ./...` for Go tests. In a fresh Git checkout with untracked source files, use `nix develop path:.` and `nix build 'path:.#amazon-image'` so Nix includes those files.
