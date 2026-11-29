{
  description = "Observatory satellite link monitor and NixOS EC2 image";

  inputs.nixpkgs.url = "nixpkgs/nixos-unstable";

  outputs = { self, nixpkgs }:
    let
      package = pkgs: component: pkgs.buildGoModule {
        pname = "observatory-${component}";
        version = "0.1.0";
        src = pkgs.lib.fileset.toSource {
          root = ./.;
          fileset = pkgs.lib.fileset.unions [ ./go.mod ./cmd ./internal ];
        };
        vendorHash = null;
        env.CGO_ENABLED = "0";
        subPackages = [ "cmd/${component}" ];
        postInstall = ''
          mv "$out/bin/${component}" "$out/bin/observatory-${component}"
        '';
      };
      ec2 = nixpkgs.lib.nixosSystem {
        modules = [
          ./nix/ec2.nix
          ({ pkgs, ... }: { services.observatory.package = package pkgs "listener"; })
        ];
      };
    in {
      nixosConfigurations.observatory = ec2;
      packages = nixpkgs.lib.genAttrs [ "x86_64-linux" "aarch64-linux" ] (system:
        let pkgs = nixpkgs.legacyPackages.${system}; in {
          agent = package pkgs "agent";
          listener = package pkgs "listener";
          default = package pkgs "agent";
        } // nixpkgs.lib.optionalAttrs (system == "x86_64-linux") {
          amazon-image = ec2.config.system.build.amazonImage;
        });
      devShells = nixpkgs.lib.genAttrs [ "x86_64-linux" "aarch64-linux" ] (system:
        let pkgs = nixpkgs.legacyPackages.${system}; in {
          default = pkgs.mkShell {
            packages = with pkgs; [ go nodejs awscli2 aws-cdk-cli openssl jq python3 ];
          };
        });
    };
}
