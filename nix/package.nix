{ buildGoModule, lib, component }:
buildGoModule {
  pname = "observatory-${component}";
  version = "0.1.0";
  src = lib.fileset.toSource {
    root = ../.;
    fileset = lib.fileset.unions [ ../go.mod ../cmd ../internal ];
  };
  vendorHash = null;
  env.CGO_ENABLED = "0";
  subPackages = [ "cmd/${component}" ];
  postInstall = ''
    mv "$out/bin/${component}" "$out/bin/observatory-${component}"
  '';
}
