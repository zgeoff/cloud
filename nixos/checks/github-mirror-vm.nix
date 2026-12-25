# services.github-mirror on a booted VM, run as the home server runs it, with real ZFS for the pool
# bulk on a disk of its own, and a stand-in for GitHub on loopback: its API and git's smart HTTP
# over TLS, on real git repos, both behind the tokens it hands out. The App key is generated in the
# VM, never a real one. On each request the stand-in reads every process's command line for a token
# it handed out. The VM boots first with no pool, then again with it.
# It needs KVM: run `bun run test:nixos github-mirror-vm`.
{ nixpkgs }:
let
  pkgs = nixpkgs.legacyPackages.x86_64-linux;
  directory = "/var/lib/github-mirror";
  appFile = "/var/lib/github-mirror-secrets/github-app.json";
  certificate = pkgs.runCommand "github-mirror-stub-tls" { nativeBuildInputs = [ pkgs.openssl ]; } ''
    mkdir $out
    openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -subj /CN=github.test \
      -addext subjectAltName=DNS:github.test,DNS:api.github.test \
      -keyout $out/key.pem -out $out/cert.pem 2> /dev/null
  '';

  # GitHub's token and repo-listing endpoints, two repos to a page, and `git http-backend` for the
  # repos under /srv/github. It reads /srv/stub/listing.json and /srv/stub/mode on each request
  stubGitHub = pkgs.writeText "stub-github.py" ''
    import base64, glob, json, os, ssl, subprocess, time, urllib.parse
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

    STATE = "/srv/stub"
    BACKEND = "${pkgs.git}/libexec/git-core/git-http-backend"


    def read(name, default):
        try:
            with open(f"{STATE}/{name}") as file:
                return file.read()
        except FileNotFoundError:
            return default


    def append(name, line):
        with open(f"{STATE}/{name}", "a") as file:
            file.write(line + "\n")


    def issued():
        return read("tokens", "").split()


    def scan_command_lines():
        for path in glob.glob("/proc/[0-9]*/cmdline"):
            try:
                with open(path, "rb") as file:
                    line = file.read().replace(b"\0", b" ").decode(errors="replace")
            except OSError:
                continue
            for program in ["git-remote-https", "curl "]:
                if program in line:
                    append("seen", program.strip())
            if any(token in line for token in issued()):
                append("leaks", line)


    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def answer(self, status, body=b"", headers=()):
            self.send_response(status)
            for name, value in headers:
                self.send_header(name, value)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def bearer(self):
            return self.headers.get("Authorization", "").removeprefix("Bearer ")

        def read_body(self):
            if self.headers.get("Transfer-Encoding") != "chunked":
                return self.rfile.read(int(self.headers.get("Content-Length", 0)))
            body = b""
            while size := int(self.rfile.readline().strip(), 16):
                body += self.rfile.read(size)
                self.rfile.readline()
            self.rfile.readline()
            return body

        def do_POST(self):
            scan_command_lines()
            url = urllib.parse.urlsplit(self.path)
            if url.path.startswith("/app/"):
                self.read_body()
                if url.path != "/app/installations/4242/access_tokens" or self.bearer().count(".") != 2:
                    return self.answer(401)
                token = f"ghs_fixture{len(issued()) + 1}"
                append("tokens", token)
                return self.answer(201, json.dumps({
                    "token": token,
                    "expires_at": "2099-01-01T00:00:00Z",
                    "permissions": {"contents": "read", "metadata": "read"},
                }).encode())
            self.run_git(url)

        def do_GET(self):
            scan_command_lines()
            url = urllib.parse.urlsplit(self.path)
            if url.path != "/installation/repositories":
                return self.run_git(url)
            if self.bearer() not in issued():
                return self.answer(401)
            page = int(urllib.parse.parse_qs(url.query)["page"][0])
            append("pages", str(page))
            while os.path.exists(f"{STATE}/hold"):
                time.sleep(0.1)
            if read("mode", "").strip() == "fail":
                return self.answer(500, b'{"message":"stand-in failure"}')
            repos = json.loads(read("listing.json", "[]"))
            removed = 1 if read("mode", "").strip() == "shrink" and page > 1 else 0
            self.answer(200, json.dumps({
                "total_count": len(repos) - removed,
                "repositories": repos[(page - 1) * 2 : page * 2],
            }).encode())

        def run_git(self, url):
            while url.path.startswith(f"/octo-owner/{read('stall', '-').strip()}.git/"):
                time.sleep(0.1)
            passwords = [f"x-access-token:{token}" for token in issued()]
            expected = ["Basic " + base64.b64encode(each.encode()).decode() for each in passwords]
            if self.headers.get("Authorization") not in expected:
                return self.answer(401, headers=[("WWW-Authenticate", 'Basic realm="stub"')])
            body = self.read_body() if self.command == "POST" else b""
            environment = {
                "PATH": os.environ["PATH"],
                "GIT_PROJECT_ROOT": "/srv/github",
                "GIT_HTTP_EXPORT_ALL": "1",
                "PATH_INFO": url.path,
                "QUERY_STRING": url.query,
                "REQUEST_METHOD": self.command,
                "CONTENT_TYPE": self.headers.get("Content-Type", ""),
                "CONTENT_LENGTH": str(len(body)),
                "HTTP_CONTENT_ENCODING": self.headers.get("Content-Encoding", ""),
                "GIT_PROTOCOL": self.headers.get("Git-Protocol", ""),
            }
            out = subprocess.run([BACKEND], input=body, env=environment, capture_output=True).stdout
            head, _, content = out.partition(b"\r\n\r\n")
            headers = [line.split(": ", 1) for line in head.decode().split("\r\n")]
            status = next((int(value.split()[0]) for name, value in headers if name == "Status"), 200)
            self.answer(status, content, [(n, v) for n, v in headers if n != "Status"])


    server = ThreadingHTTPServer(("127.0.0.1", 443), Handler)
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain("${certificate}/cert.pem", "${certificate}/key.pem")
    server.socket = context.wrap_socket(server.socket, server_side=True)
    server.serve_forever()
  '';
in
pkgs.testers.runNixOSTest {
  name = "github-mirror-vm";
  nodes.machine =
    { config, ... }:
    {
      imports = [ ../modules/github-mirror.nix ];
      services.github-mirror = {
        enable = true;
        owner = "octo-owner";
        apiURL = "https://api.github.test";
        gitURL = "https://github.test";
        quota = "200M";
        gitTimeLimit = "20s";
      };

      # the module's mount, which the VM would otherwise drop
      virtualisation.fileSystems.${directory} = config.services.github-mirror.fileSystem;
      # the script starts the unit faster than systemd's start limit allows, which an hourly run never does
      systemd.services.github-mirror.startLimitIntervalSec = 0;
      virtualisation.emptyDiskImages = [ 1024 ];
      boot.supportedFilesystems = [ "zfs" ];
      boot.zfs.extraPools = [ "bulk" ];
      boot.zfs.devNodes = "/dev";
      networking.hostId = "0badc0de";

      services.openssh.enable = true;
      users.users.other.isNormalUser = true;
      networking.hosts."127.0.0.1" = [
        "github.test"
        "api.github.test"
      ];
      security.pki.certificateFiles = [ "${certificate}/cert.pem" ];

      systemd.services.stub-github = {
        wantedBy = [ "multi-user.target" ];
        path = [ pkgs.git ];
        serviceConfig.ExecStart = "${pkgs.python3}/bin/python3 ${stubGitHub}";
      };

      environment.systemPackages = [
        pkgs.jq
        pkgs.openssl
      ];
    };

  testScript = ''
    import json
    import shlex

    directory = "${directory}"
    mirrors = f"{directory}/octo-owner"
    upstreams = "/srv/github/octo-owner"
    git = "git -c user.name=fixture -c user.email=fixture@example.org -c safe.directory='*'"


    def setup_timers():
        machine.succeed("systemctl stop github-mirror.timer github-mirror-snapshot.timer")


    def make_upstream(name):
        """a repo on the stand-in with one commit on main"""
        path = f"{upstreams}/{name}.git"
        machine.succeed(
            f"git init -q --bare --initial-branch=main {path}",
            f"git -C {path} config maintenance.auto false",
        )
        commit(name, "main", "first")


    def commit(name, branch, message, parent=True):
        """a commit on a branch of an upstream; without a parent it replaces the branch's history"""
        path = f"{upstreams}/{name}.git"
        tree = machine.succeed(f"git -C {path} hash-object -t tree -w /dev/null").strip()
        status, head = machine.execute(f"git -C {path} rev-parse -q --verify refs/heads/{branch}")
        link = f"-p {head.strip()}" if parent and status == 0 else ""
        made = machine.succeed(f"{git} -C {path} commit-tree {tree} {link} -m {message}").strip()
        machine.succeed(f"git -C {path} update-ref refs/heads/{branch} {made}")
        return made


    ids = {}


    def listed(name, **fields):
        entry = {"id": ids.setdefault(name, len(ids) + 1), "name": name, "owner": {"login": "octo-owner"}, "fork": False, "archived": False}
        return {**entry, **fields}


    def set_listing(repos):
        machine.succeed(f"echo {shlex.quote(json.dumps(repos))} > /srv/stub/listing.json")


    def refs(path):
        return machine.succeed(f"{git} -C {path} for-each-ref --format='%(refname) %(objectname)'")


    def run_mirror():
        """the unit's run, and what it logged"""
        machine.succeed("journalctl --sync")
        cursor = machine.succeed("journalctl -n 0 --show-cursor").split("cursor: ")[1].strip()
        status, _ = machine.execute("systemctl start github-mirror.service")
        machine.succeed("journalctl --sync")
        log = machine.succeed(f"journalctl -u github-mirror.service -o cat --after-cursor='{cursor}'")
        return status, log


    def mark_success():
        machine.succeed(f"echo 1 > {directory}/last-success")


    def last_success():
        return machine.succeed(f"cat {directory}/last-success").strip()


    def mirrored():
        return machine.succeed(f"ls -A {mirrors}").split()


    machine.wait_for_unit("multi-user.target", timeout=600)
    setup_timers()
    machine.succeed(
        "mkdir -p /srv/stub /srv/github/octo-owner",
        "openssl genrsa -out /root/app.pem 2048",
    )


    with subtest("it boots the VM under KVM, not QEMU's emulation"):
        virt = machine.succeed("systemd-detect-virt").strip()

        assert virt == "kvm", f"the VM runs under {virt!r}: QEMU fell back from KVM"


    with subtest("it boots with the pool missing, and then writes nothing to the root disk"):
        machine.succeed(
            "umask 077 && jq -n --rawfile key /root/app.pem "
            "'{client_id: \"Iv23fixture\", installation_id: 4242, private_key: $key}' "
            "> ${appFile}"
        )
        machine.fail("zpool list bulk")

        for unit in ["github-mirror", "github-mirror-snapshot"]:
            status, out = machine.execute(f"systemctl start {unit}.service 2>&1")
            assert status != 0, out
            assert f"A dependency job for {unit}.service failed" in out, out
        machine.succeed("systemctl is-active sshd.service")
        machine.fail(f"findmnt {directory}")
        status, out = machine.execute(f"ls -A {directory} 2>/dev/null")
        assert out == "", out


    with subtest("it makes the dataset with its quota and mounts it at boot"):
        machine.succeed("zpool create -O mountpoint=none bulk /dev/vdb")
        machine.shutdown()
        machine.start()
        machine.wait_for_unit("multi-user.target", timeout=600)
        machine.wait_for_unit("github-mirror-dataset.service", timeout=120)
        setup_timers()
        machine.wait_for_unit("stub-github.service", timeout=60)
        machine.wait_for_open_port(443, timeout=60)

        mounted = machine.wait_until_succeeds(f"findmnt -n -o SOURCE,FSTYPE {directory}", timeout=60)
        assert mounted.split() == ["bulk/github-mirror", "zfs"], mounted
        waited = machine.succeed("systemctl show -P After multi-user.target").split()
        assert "github-mirror-dataset.service" not in waited, waited
        quota = machine.succeed("zfs get -H -o value quota bulk/github-mirror").strip()
        assert quota == "200M", quota


    with subtest("it skips the run while the App file is missing"):
        machine.succeed("test $(stat -c '%a %U' /var/lib/github-mirror-secrets | tr ' ' :) = 700:root")
        machine.succeed("mv ${appFile} /root/app.json")

        machine.succeed("systemctl start github-mirror.service")

        condition = machine.succeed("systemctl show -P ConditionResult github-mirror.service").strip()
        assert condition == "no", condition
        machine.fail("test -e /srv/stub/tokens")
        machine.succeed("mv /root/app.json ${appFile}")


    with subtest("it clones every page of the owner's repos, and no fork, archived repo or other owner's"):
        for name in ["alpha", "beta", "gamma", ".github", "forked", "retired"]:
            make_upstream(name)
        machine.succeed(
            f"git init -q --bare --initial-branch=main {upstreams}/empty.git",
            f"git -C {upstreams}/empty.git config maintenance.auto false",
        )
        commit("alpha", "feature", "feature")
        machine.succeed(
            f"git -C {upstreams}/alpha.git tag v1 main",
            f"git -C {upstreams}/alpha.git update-ref refs/pull/1/head feature",
        )
        set_listing([
            listed("alpha"),
            listed("forked", fork=True),
            listed("retired", archived=True),
            listed("beta", private=True),
            listed("elsewhere", owner={"login": "someone-else"}),
            listed("gamma"),
            listed(".github"),
            listed("empty"),
        ])

        before = int(machine.succeed("date +%s"))
        status, log = run_mirror()
        after = int(machine.succeed("date +%s"))

        assert status == 0, log
        assert sorted(mirrored()) == [".github.git", "alpha.git", "beta.git", "empty.git", "gamma.git"], mirrored()
        assert machine.succeed("cat /srv/stub/pages").split() == ["1", "2", "3", "4"]
        assert refs(f"{mirrors}/alpha.git") == refs(f"{upstreams}/alpha.git")
        assert "refs/pull/1/head" in refs(f"{mirrors}/alpha.git")
        bare = machine.succeed(f"{git} -C {mirrors}/alpha.git rev-parse --is-bare-repository").strip()
        assert bare == "true", bare
        assert before <= int(last_success()) <= after, last_success()


    with subtest("it lets any local user read last-success, and none a mirror"):
        machine.succeed(f"runuser -u other -- cat {directory}/last-success")

        status, out = machine.execute(f"runuser -u other -- ls {mirrors} 2>&1")
        assert status != 0, out
        assert "Permission denied" in out, out


    with subtest("it fetches a force-push, a deleted branch and a new default branch"):
        rewritten = commit("alpha", "main", "rewritten", parent=False)
        commit("alpha", "trunk", "trunk")
        machine.succeed(
            f"git -C {upstreams}/alpha.git update-ref -d refs/heads/feature",
            f"git -C {upstreams}/alpha.git tag -d v1",
            f"git -C {upstreams}/alpha.git symbolic-ref HEAD refs/heads/trunk",
        )

        status, log = run_mirror()

        assert status == 0, log
        assert refs(f"{mirrors}/alpha.git") == refs(f"{upstreams}/alpha.git")
        assert f"refs/heads/main {rewritten}" in refs(f"{mirrors}/alpha.git")
        assert "refs/heads/feature" not in refs(f"{mirrors}/alpha.git")
        head = machine.succeed(f"{git} -C {mirrors}/alpha.git symbolic-ref HEAD").strip()
        assert head == "refs/heads/trunk", head


    with subtest("it fails a failed listing, an empty one and one with no repo to mirror, and keeps the mirrors"):
        mark_success()
        kept = sorted(mirrored())

        machine.succeed("echo fail > /srv/stub/mode")
        status, log = run_mirror()
        assert status != 0, log
        assert "GitHub answered the listing request with HTTP 500" in log, log
        machine.succeed("rm /srv/stub/mode")

        set_listing([listed("alpha"), listed("beta"), listed("gamma")])
        machine.succeed("echo shrink > /srv/stub/mode")
        status, log = run_mirror()
        assert status != 0, log
        assert "the listing changed between pages, from 3 to 2 repos" in log, log
        machine.succeed("rm /srv/stub/mode")

        for repos in [[], [listed("forked", fork=True)]]:
            set_listing(repos)
            status, log = run_mirror()
            assert status != 0, log
            assert "the listing holds no repo of octo-owner to mirror" in log, log

        assert sorted(mirrored()) == kept, mirrored()
        assert last_success() == "1", last_success()


    with subtest("it mirrors the other repos beside a broken one, and exits non-zero"):
        newest = commit("beta", "main", "second")
        set_listing([listed("alpha"), listed("missing"), listed("../escape"), listed("beta")])

        status, log = run_mirror()

        assert status != 0, log
        assert "github-mirror: missing failed" in log, log
        assert "2 of the repos failed" in log, log
        assert f"refs/heads/main {newest}" in refs(f"{mirrors}/beta.git")
        machine.fail(f"test -e {mirrors}/missing.git")
        machine.fail(f"test -e {directory}/escape.git")
        assert last_success() == "1", last_success()


    with subtest("it stops a repo that stalls at the time limit, and mirrors the ones after it"):
        newest = commit("beta", "main", "third")
        machine.succeed("echo alpha > /srv/stub/stall")

        status, log = run_mirror()

        assert status != 0, log
        assert "git passed the time limit of 20s" in log, log
        assert "github-mirror: alpha failed" in log, log
        assert f"refs/heads/main {newest}" in refs(f"{mirrors}/beta.git")
        machine.succeed("rm /srv/stub/stall")


    with subtest("it moves a mirror aside when another repo takes its name"):
        earlier = refs(f"{mirrors}/beta.git")
        machine.succeed(f"rm -rf {upstreams}/beta.git")
        make_upstream("beta")
        ids["beta"] = 99
        set_listing([listed("alpha"), listed("beta")])

        status, log = run_mirror()

        assert status == 0, log
        assert refs(f"{mirrors}/beta.git") == refs(f"{upstreams}/beta.git")
        [aside] = machine.succeed(f"ls -d {directory}/.replaced/*/beta.git").split()
        assert refs(aside) == earlier, refs(aside)


    with subtest("it keeps the mirror of a repo that vanished upstream"):
        kept = refs(f"{mirrors}/gamma.git")
        machine.succeed(f"rm -rf {upstreams}/gamma.git")
        set_listing([listed("alpha"), listed("beta")])

        status, log = run_mirror()

        assert status == 0, log
        assert refs(f"{mirrors}/gamma.git") == kept
        assert last_success() != "1", last_success()


    with subtest("it runs git fsck on a mirror once a week, and fails the run on a bad object"):
        bad = f"{mirrors}/beta.git/objects/ab"
        stamp = f"{mirrors}/beta.git/github-mirror-fsck"
        machine.succeed(
            f"install -d -o github-mirror -g github-mirror {bad}",
            f"echo garbage > {bad}/{'c' * 38} && chown github-mirror: {bad}/*",
        )

        status, log = run_mirror()
        assert status == 0, log

        machine.succeed(f"echo $(( $(date +%s) - 8 * 86400 )) > {stamp}")
        aged = machine.succeed(f"cat {stamp}")
        status, log = run_mirror()
        assert status != 0, log
        assert "github-mirror: beta failed" in log, log
        assert machine.succeed(f"cat {stamp}") == aged

        machine.succeed(f"rm -rf {bad}")
        status, log = run_mirror()
        assert status == 0, log
        assert machine.succeed(f"cat {stamp}") != aged


    with subtest("it checks the mirrors that GitHub no longer lists, and fails the run on a bad object"):
        [aside] = machine.succeed(f"ls -d {directory}/.replaced/*/beta.git").split()

        for mirror, shown in [
            (f"{mirrors}/gamma.git", "octo-owner/gamma.git"),
            (aside, aside.removeprefix(f"{directory}/")),
        ]:
            machine.succeed(
                f"install -d -o github-mirror -g github-mirror {mirror}/objects/ab",
                f"echo garbage > {mirror}/objects/ab/{'c' * 38} && chown github-mirror: {mirror}/objects/ab/*",
                f"rm -f {mirror}/github-mirror-fsck",
            )

            status, log = run_mirror()

            assert status != 0, log
            assert f"github-mirror: {shown} failed" in log, log
            machine.succeed(f"rm -rf {mirror}/objects/ab")


    with subtest("it writes only the mirror's directory and its runtime directory, with no capability"):
        machine.succeed("touch /srv/stub/hold && : > /srv/stub/pages")
        machine.succeed("systemctl start --no-block github-mirror.service")
        machine.wait_until_succeeds("test -s /srv/stub/pages", timeout=60)
        pid = machine.succeed("systemctl show -P MainPID github-mirror.service").strip()
        inside = f"nsenter -t {pid} -m -S $(id -u github-mirror) -G $(id -g github-mirror) --"

        for probe in ["/tmp/probe", "/var/tmp/probe", "/var/lib/probe", "/etc/probe", "/srv/probe"]:
            status, out = machine.execute(f"nsenter -t {pid} -m -- touch {probe} 2>&1")
            assert status != 0, f"the service writes {probe}: {out}"
            assert "Read-only file system" in out, f"{probe}: {out}"
        machine.succeed(f"{inside} touch {directory}/probe && rm {directory}/probe")

        status, out = machine.execute(f"{inside} cat ${appFile} 2>&1")
        assert status != 0, out

        process = machine.succeed(f"cat /proc/{pid}/status")
        fields = dict(line.split(":\t", 1) for line in process.splitlines())
        assert int(fields["CapEff"], 16) == 0 and int(fields["CapBnd"], 16) == 0, process
        assert fields["NoNewPrivs"] == "1", process

        machine.succeed("rm /srv/stub/hold")
        machine.wait_until_succeeds("test $(systemctl is-active github-mirror.service) = inactive", timeout=60)


    with subtest("it puts no token in a command line, a remote URL, a file or the journal"):
        machine.succeed("journalctl --sync")
        seen = set(machine.succeed("cat /srv/stub/seen").split())
        assert seen >= {"git-remote-https", "curl"}, f"the stand-in read no command line of {seen}"
        machine.fail("test -e /srv/stub/leaks")

        url = machine.succeed(f"{git} -C {mirrors}/alpha.git config remote.origin.url").strip()
        assert url == "https://github.test/octo-owner/alpha.git", url

        for place in [directory, "/run", "/tmp", "/etc"]:
            status, out = machine.execute(f"grep -rIl ghs_fixture {place} 2>/dev/null")
            assert out == "", f"a token is in {out}"
        status, out = machine.execute("journalctl -o cat | grep -F ghs_fixture")
        assert out == "", out
        machine.fail("test -e /run/github-mirror")


    with subtest("it lets root clone a mirror over SSH"):
        machine.succeed(
            "mkdir -p /root/.ssh && ssh-keygen -q -t ed25519 -N ''' -f /root/.ssh/id_ed25519",
            "cp /root/.ssh/id_ed25519.pub /root/.ssh/authorized_keys",
        )

        machine.succeed(
            "GIT_SSH_COMMAND='ssh -o StrictHostKeyChecking=accept-new' "
            f"git clone -q -c maintenance.auto=false root@localhost:{mirrors}/alpha.git /root/cloned"
        )

        branch = machine.succeed("git -C /root/cloned rev-parse --abbrev-ref HEAD").strip()
        assert branch == "trunk", branch


    with subtest("it keeps 30 daily snapshots, and every snapshot made by hand"):
        machine.succeed(
            "zfs snapshot bulk/github-mirror@by-hand",
            "zfs snapshot bulk/github-mirror@github-mirror-operator-pin",
        )
        old = [f"github-mirror-2000-01-{day:02d}" for day in range(1, 32)]
        for snapshot in old:
            machine.succeed(f"zfs snapshot -o github-mirror:daily=yes bulk/github-mirror@{snapshot}")
        today = "github-mirror-" + machine.succeed("date -u +%F").strip()

        machine.succeed("systemctl start github-mirror-snapshot.service")
        machine.succeed("systemctl start github-mirror-snapshot.service")

        names = machine.succeed("zfs list -H -t snapshot -o name -s creation -d 1 bulk/github-mirror").split()
        expected = ["by-hand", "github-mirror-operator-pin", *old[2:], today]
        assert names == [f"bulk/github-mirror@{name}" for name in expected], names


    with subtest("it keeps the branch of a force-push readable in the day's snapshot"):
        before = refs(f"{mirrors}/alpha.git")
        commit("alpha", "main", "again", parent=False)

        status, log = run_mirror()

        assert status == 0, log
        assert refs(f"{mirrors}/alpha.git") != before
        today = "github-mirror-" + machine.succeed("date -u +%F").strip()
        saved = refs(f"{directory}/.zfs/snapshot/{today}/octo-owner/alpha.git")
        assert saved == before, saved

        machine.succeed(
            "GIT_SSH_COMMAND='ssh -o StrictHostKeyChecking=accept-new' git clone -q --mirror "
            "-c maintenance.auto=false "
            f"root@localhost:{directory}/.zfs/snapshot/{today}/octo-owner/alpha.git /root/restored.git"
        )
        assert refs("/root/restored.git") == before


    with subtest("it runs the mirror hourly and the snapshot daily, and catches up a missed run"):
        for timer, calendar in [("github-mirror", "*-*-* *:00:00"), ("github-mirror-snapshot", "*-*-* 00:00:00")]:
            shown = machine.succeed(f"systemctl cat {timer}.timer")
            assert "Persistent=true" in shown, shown
            machine.succeed(f"systemctl start {timer}.timer")
            next_run = machine.succeed(f"systemctl show -P TimersCalendar {timer}.timer")
            assert calendar in next_run, next_run


    with subtest("it runs both at once when a run was missed while they were off"):
        today = "bulk/github-mirror@github-mirror-" + machine.succeed("date -u +%F").strip()
        setup_timers()
        machine.succeed(f"zfs destroy {today}", ": > /srv/stub/pages")
        for timer in ["github-mirror", "github-mirror-snapshot"]:
            machine.succeed(f"touch -d '2 days ago' /var/lib/systemd/timers/stamp-{timer}.timer")

        machine.succeed("systemctl start github-mirror.timer github-mirror-snapshot.timer")

        machine.wait_until_succeeds("test -s /srv/stub/pages", timeout=60)
        machine.wait_until_succeeds(f"zfs list -H -t snapshot {today}", timeout=60)
  '';
}
