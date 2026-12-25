# The source of a workspace package that runs from its TypeScript, beside a node_modules of its
# runtime dependencies. The test files and src/test-utils, which hold the stand-ins, stay out. The
# dependencies are the closure of the package's `dependencies` in the workspace's bun.lock: each
# one's npm tarball, fetched at the locked version and checked against the lock's sha512, and
# unpacked where bun's isolated-less layout puts it. A version that the lock nests under another
# package goes to that package's own node_modules, so two versions of one package can coexist.
{
  lib,
  fetchurl,
  runCommand,
}:
{
  # the derivation's name
  name,
  # the package's folder in the repo, such as ../../packages/git-mirror
  root,
  # the package's key in bun.lock's workspaces, such as packages/git-mirror
  workspace,
}:
let
  modules = lib.fileset.toSource {
    inherit root;
    fileset = lib.fileset.difference (lib.fileset.fileFilter (
      file: file.hasExt "ts" && !(lib.hasSuffix ".test.ts" file.name)
    ) root) (root + "/src/test-utils");
  };

  # bun.lock is JSON with trailing commas, which builtins.fromJSON refuses
  lockText = builtins.readFile ../../bun.lock;
  lock = builtins.fromJSON (
    lib.concatMapStrings (part: if builtins.isList part then builtins.head part else part) (
      builtins.split ",([[:space:]]*[]}])" lockText
    )
  );

  # The lock's entry for a dependency of the package at `chain`, a list of package names from the
  # top: its own nested entry first, then each ancestor's, then the top level's. An entry is
  # [ "<name>@<version>", "<registry>", { dependencies, … }, "<integrity>" ].
  resolve =
    chain: dependency:
    let
      candidates = map (
        depth:
        let
          path = lib.take depth chain ++ [ dependency ];
        in
        {
          chain = path;
          key = lib.concatStringsSep "/" path;
        }
      ) (lib.reverseList (lib.range 0 (lib.length chain)));
    in
    lib.findFirst (
      candidate: lock.packages ? ${candidate.key}
    ) (throw "bun.lock has no ${dependency} for ${lib.concatStringsSep " > " chain}") candidates;

  # the runtime closure: each package's `dependencies`, never its peers or its dev dependencies
  collectClosure =
    seen: chain: names:
    lib.foldl' (
      acc: name:
      let
        resolved = resolve chain name;
        entry = lock.packages.${resolved.key};
      in
      if acc ? ${resolved.key} then
        acc
      else
        collectClosure (
          acc
          // {
            ${resolved.key} = {
              inherit entry name;
              inherit (resolved) chain;
            };
          }
        ) resolved.chain (builtins.attrNames ((builtins.elemAt entry 2).dependencies or { }))
    ) seen names;

  closure = collectClosure { } [ ] (
    builtins.attrNames (lock.workspaces.${workspace}.dependencies or { })
  );

  fetchLocked =
    package:
    let
      id = builtins.head package.entry;
      version = lib.last (lib.splitString "@" id);
    in
    {
      location = lib.concatStringsSep "/node_modules/" package.chain;
      tarball = fetchurl {
        url = "https://registry.npmjs.org/${package.name}/-/${baseNameOf package.name}-${version}.tgz";
        hash = lib.last package.entry;
      };
    };

  dependencies = map fetchLocked (builtins.attrValues closure);
in
runCommand name { } ''
  cp -r ${modules} $out
  chmod -R u+w $out
  ${lib.concatMapStrings (dependency: ''
    mkdir -p "$out/node_modules/${dependency.location}"
    tar -xzf ${dependency.tarball} -C "$out/node_modules/${dependency.location}" --strip-components=1
  '') dependencies}
''
