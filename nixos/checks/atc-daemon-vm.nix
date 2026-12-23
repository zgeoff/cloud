# services.atc-daemon on a booted VM, with the pinned atc release, run as the host runs it: the
# gateway token is a root-only file that systemd's LoadCredential reads. The atc-daemon check only
# evaluates the module, so a token file that atc refuses at start, as atc 7.4.0 refuses one that
# another user owns, passes it; here the daemon must open its port. The imp target names a loopback
# impd that the VM never runs, because the daemon reaches impd only when a session starts.
# The read-only GitHub token's minter runs as the host runs it too, against a stand-in of GitHub's
# token endpoint over TLS, with a fixture App key that the check generates, never a real one.
# It needs KVM: run `bun run test:nixos atc-daemon-vm`.
{ nixpkgs }:
let
  pkgs = nixpkgs.legacyPackages.x86_64-linux;
  atc = pkgs.callPackage ../packages/atc.nix { };
  secrets = "/var/lib/atc-daemon-secrets";
  port = 8415;
  # 32 bytes or more, as atc needs; fixed values, never a real token
  gatewayToken = "gateway-fixture-bearer-0123456789abcdef-0123456789abcdef";
  # a fixed fake clone token, never a real one
  cloneToken = "clone-fixture-token-0123456789abcdef";
  rotatedToken = "gateway-fixture-rotated-0123456789abcdef-0123456789abcdef";
  # the token the stand-in hands out, never a real one
  appToken = "ghs_vm.fixture-token";
  apiHost = "api.github.test";
  # a self-signed certificate for the stand-in, and a fixture App key
  fixtures = pkgs.runCommand "atc-github-token-fixtures" { nativeBuildInputs = [ pkgs.openssl ]; } ''
    mkdir $out
    openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -subj /CN=${apiHost} \
      -addext subjectAltName=DNS:${apiHost} -keyout $out/tls-key.pem -out $out/tls-cert.pem 2> /dev/null
    openssl genrsa -out $out/app-key.pem 2048 2> /dev/null
  '';
  # answers the installation token request with appToken, contents and metadata read, as GitHub
  # answers it, when it carries a bearer, and records each request's method, path and whether the
  # bearer came
  stubTokenAPI = pkgs.writeText "stub-token-api.py" ''
    import http.server, json, ssl

    class Handler(http.server.BaseHTTPRequestHandler):
        def do_POST(self):
            bearer = self.headers.get("Authorization", "").startswith("Bearer ")
            with open("/var/lib/stub-token-api/requests", "a") as log:
                log.write(f"{self.command} {self.path} bearer={bearer}\n")
            if self.path != "/app/installations/4242/access_tokens" or not bearer:
                self.send_response(401)
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            body = json.dumps({
                "token": "${appToken}",
                "expires_at": "2099-01-01T00:00:00Z",
                "permissions": {"contents": "read", "metadata": "read"},
            }).encode()
            self.send_response(201)
            self.send_header("Content-Type", "application/json")
            # curl reads to the end of the body, so the close without a TLS close_notify ends no read
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

    server = http.server.HTTPServer(("127.0.0.1", 443), Handler)
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain("${fixtures}/tls-cert.pem", "${fixtures}/tls-key.pem")
    server.socket = context.wrap_socket(server.socket, server_side=True)
    server.serve_forever()
  '';
in
pkgs.testers.runNixOSTest {
  name = "atc-daemon-vm";
  nodes.machine = {
    imports = [ ../modules/atc-daemon.nix ];
    services.atc-daemon = {
      enable = true;
      package = atc;
      listen = "127.0.0.1:${toString port}";
      tokenFile = "${secrets}/gateway-token";
      impTokenFile = "${secrets}/imp-token";
      environmentCredentials.ATC_GIT_CLONE_TOKEN = "${secrets}/git-clone-token";
      githubAppToken = {
        enable = true;
        appFile = "${secrets}/github-app.json";
        apiURL = "https://${apiHost}";
      };
      targets.fixture = {
        provider = "imp";
        url = "http://127.0.0.1:7070";
        tokenFile = "/run/credentials/atc-daemon.service/imp-token";
        impPrefix = "harness-";
      };
      defaultTarget = "fixture";
      principals.fixture-client.targets = [ "fixture" ];
    };
    # a test VM leaves out switch-to-configuration, which a host rollback runs
    system.switch.enable = true;
    networking.hosts."127.0.0.1" = [ apiHost ];
    security.pki.certificateFiles = [ "${fixtures}/tls-cert.pem" ];
    systemd.services.stub-token-api = {
      wantedBy = [ "multi-user.target" ];
      serviceConfig = {
        ExecStart = "${pkgs.python3}/bin/python3 ${stubTokenAPI}";
        StateDirectory = "stub-token-api";
      };
    };
    # the token files as the host's install scripts leave them: root's, mode 0400, in a directory
    # of mode 0700, written before the daemon's first start
    systemd.services.fixture-atc-tokens = {
      requiredBy = [ "atc-daemon.service" ];
      before = [
        "atc-daemon.service"
        "atc-daemon-env-credentials.service"
      ];
      serviceConfig = {
        Type = "oneshot";
        RemainAfterExit = true;
      };
      script = ''
        umask 077
        mkdir -p ${secrets}
        printf '%s\n' ${gatewayToken} > ${secrets}/gateway-token
        printf '%s\n' imp-fixture-bearer > ${secrets}/imp-token
        printf '%s\n' ${cloneToken} > ${secrets}/git-clone-token
        chmod 0400 ${secrets}/gateway-token ${secrets}/imp-token ${secrets}/git-clone-token
      '';
    };
  };

  testScript = ''
    secrets = "${secrets}"
    staged = "/run/atc-daemon/gateway-token"


    def assert_serving():
        """the daemon listens, which atc does only after it loads its token file, and systemd
        never restarted it"""
        machine.wait_for_open_port(${toString port}, timeout=60)
        state = machine.succeed("systemctl show -P ActiveState atc-daemon.service").strip()
        assert state == "active", f"atc-daemon.service is {state}"
        restarts = machine.succeed("systemctl show -P NRestarts atc-daemon.service").strip()
        assert restarts == "0", f"systemd restarted atc-daemon.service {restarts} times"


    machine.wait_for_unit("multi-user.target")


    with subtest("it boots the VM under KVM, not QEMU's emulation"):
        virt = machine.succeed("systemd-detect-virt").strip()

        assert virt == "kvm", f"the VM runs under {virt!r}: QEMU fell back from KVM"


    with subtest("it runs the daemon on a copy of the gateway token that the daemon's user owns, mode 0600, on tmpfs"):
        assert_serving()

        found = machine.succeed(f"stat -c '%n %U %G %a' /run/atc-daemon {staged}")
        assert found == f"/run/atc-daemon atc atc 700\n{staged} atc atc 600\n", found
        fs = machine.succeed(f"findmnt -n -o FSTYPE -T {staged}").strip()
        assert fs == "tmpfs", f"{staged} is on {fs}"
        machine.succeed(f"cmp {staged} {secrets}/gateway-token")


    with subtest("it puts back the database from before a newer atc migrated it, and this atc starts on it"):
        database = "/var/lib/atc-daemon/.local/state/atc/atc.db"
        copies = "/var/lib/atc-daemon/database-copies"
        sqlite = "runuser -u atc -- ${pkgs.sqlite}/bin/sqlite3"
        since = machine.succeed("date -u +%Y%m%dT%H%M%SZ").strip()
        # a last version other than this one, as on a host that ran an older atc
        machine.succeed("systemctl stop atc-daemon.service")
        machine.succeed(f"echo 0.0.1 | runuser -u atc -- tee {copies}/last-version")
        machine.succeed("systemctl start atc-daemon.service")
        assert_serving()
        # the migration a newer atc would add
        machine.succeed("systemctl stop atc-daemon.service")
        machine.succeed(
            f"{sqlite} {database} \"insert into kysely_migration select '999_later', max(timestamp) from kysely_migration\""
        )
        machine.succeed("systemctl start atc-daemon.service")
        machine.wait_until_succeeds(
            "journalctl --no-pager -b -u atc-daemon.service | grep -F 999_later", timeout=60
        )

        machine.succeed(f"atc-daemon-database roll-back {since}")
        state = machine.succeed("systemctl show -P ActiveState atc-daemon.service").strip()
        assert state != "active", "atc-daemon.service runs after the rollback of its database"

        # the program that a host rollback runs next, which has to start the stopped daemon
        machine.succeed("/run/current-system/bin/switch-to-configuration test")
        assert_serving()
        found = machine.succeed(f"{sqlite} {database} \"select count(*) from kysely_migration where name = '999_later'\"").strip()
        assert found == "0", f"the database holds {found} rows of the later migration"
        kept = machine.succeed(f"{sqlite} {copies}/*-replaced/atc.db \"select count(*) from kysely_migration where name = '999_later'\"").strip()
        assert kept == "1", f"the replaced database holds {kept} rows of the later migration"
        owners = machine.succeed(f"stat -c %U {database} {copies}/*-replaced").split()
        assert owners == ["atc", "atc"], f"the database and the replaced copy belong to {owners}"


    with subtest("it reads a rewritten gateway token after a restart"):
        machine.succeed(f"umask 077 && printf '%s\\n' ${rotatedToken} > {secrets}/gateway-token")
        machine.succeed("systemctl restart atc-daemon.service")

        assert_serving()
        assert machine.succeed(f"cat {staged}") == "${rotatedToken}\n"


    with subtest("it runs atc with the clone token in its environment, newline stripped"):
        assert_serving()

        pid = machine.succeed("systemctl show -P MainPID atc-daemon.service").strip()
        found = machine.succeed(f"tr '\\0' '\\n' < /proc/{pid}/environ | grep '^ATC_GIT_CLONE_TOKEN='")
        assert found == "ATC_GIT_CLONE_TOKEN=${cloneToken}\n", "the daemon's variable differs from the file"


    with subtest("it keeps the clone token out of the journal"):
        machine.fail("journalctl --no-pager -b | grep -F ${cloneToken}")


    with subtest("it fails the start, naming the credential and not its value, when the file is missing"):
        machine.succeed("systemctl stop atc-daemon.service")
        machine.succeed(f"mv {secrets}/git-clone-token {secrets}/git-clone-token.away")
        machine.fail("systemctl start atc-daemon.service")

        unit_log = machine.succeed("journalctl --no-pager -u atc-daemon-env-credentials.service -b")
        assert "credential env-ATC_GIT_CLONE_TOKEN (for ATC_GIT_CLONE_TOKEN) is missing or empty" in unit_log, unit_log
        assert "${cloneToken}" not in unit_log, "the journal holds the token"

        machine.succeed(f"mv {secrets}/git-clone-token.away {secrets}/git-clone-token")
        machine.succeed("systemctl reset-failed atc-daemon.service; systemctl start atc-daemon.service")
        assert_serving()


    with subtest("it skips the token minter while the App file is missing, and the daemon serves on"):
        machine.succeed("systemctl start atc-github-token.service")

        condition = machine.succeed("systemctl show -P ConditionResult atc-github-token.service").strip()
        assert condition == "no", f"the minter's condition is {condition}"
        machine.fail("test -e /run/atc-github-token/token")
        assert_serving()


    with subtest("it mints the token into a file that only the atc group reads, and the daemon's git hands it to github.com alone"):
        machine.wait_for_open_port(443)
        machine.succeed(
            f"umask 077 && ${pkgs.jq}/bin/jq -n --rawfile key ${fixtures}/app-key.pem "
            f"'{{client_id: \"Iv23fixture\", installation_id: \"4242\", private_key: $key}}' > {secrets}/github-app.json"
        )
        machine.succeed("systemctl start atc-github-token.service")

        found = machine.succeed("stat -c '%U %G %a' /run/atc-github-token /run/atc-github-token/token")
        assert found == "atc-github-token atc 2750\natc-github-token atc 440\n", found
        requests = machine.succeed("cat /var/lib/stub-token-api/requests")
        assert requests == "POST /app/installations/4242/access_tokens bearer=True\n", requests
        machine.fail("runuser -u nobody -- cat /run/atc-github-token/token")

        pid = machine.succeed("systemctl show -P MainPID atc-daemon.service").strip()
        git_config = machine.succeed(
            f"tr '\\0' '\\n' < /proc/{pid}/environ | sed -n 's/^GIT_CONFIG_GLOBAL=//p'"
        ).strip()
        fill = f"runuser -u atc -- env GIT_CONFIG_GLOBAL={git_config} GIT_TERMINAL_PROMPT=0 ${pkgs.git}/bin/git credential fill"
        answer = machine.succeed(f"printf 'protocol=https\\nhost=github.com\\n\\n' | {fill}")
        assert answer == "protocol=https\nhost=github.com\nusername=x-access-token\npassword=${appToken}\n", answer
        machine.fail(f"printf 'protocol=https\\nhost=gitlab.com\\n\\n' | {fill}")


    with subtest("it keeps the App key, the JWT and the token out of the journal"):
        journal = machine.succeed("journalctl --no-pager -b")

        assert "${appToken}" not in journal, "the journal holds the token"
        assert "Bearer" not in journal, "the journal holds a bearer"
        assert "PRIVATE KEY" not in journal, "the journal holds the key"


    with subtest("it removes the copy of the gateway token when the daemon stops"):
        machine.succeed("systemctl stop atc-daemon.service")

        machine.fail("test -e /run/atc-daemon")
  '';
}
