{
  description = "Observatory satellite link monitor and NixOS EC2 image";

  inputs.nixpkgs.url = "nixpkgs/nixos-unstable";

  outputs = { self, nixpkgs }:
    let
      package = pkgs: component: pkgs.callPackage ./nix/package.nix { inherit component; };
      cdkCli = pkgs: pkgs.stdenvNoCC.mkDerivation (finalAttrs: {
        pname = "aws-cdk-cli";
        version = "2.1135.0";
        # Use the bundled release, which includes the CloudFormation bootstrap template.
        src = pkgs.fetchurl {
          url = "https://registry.npmjs.org/aws-cdk/-/aws-cdk-${finalAttrs.version}.tgz";
          hash = "sha512-Vfz2kllheB+8y9audOtcw0qo0v6EnjxfO2pK7x6eSulHmD0GaAvkqrg6MF+20wxE2KTyuY1UDBzICO+nHUaFtA==";
        };
        nativeBuildInputs = [ pkgs.makeWrapper ];
        dontBuild = true;
        installPhase = ''
          runHook preInstall
          mkdir -p "$out/lib/aws-cdk"
          cp -R . "$out/lib/aws-cdk"
          makeWrapper ${pkgs.nodejs}/bin/node "$out/bin/cdk" \
            --add-flags "$out/lib/aws-cdk/bin/cdk"
          runHook postInstall
        '';
        doInstallCheck = true;
        installCheckPhase = ''
          runHook preInstallCheck
          AWS_EC2_METADATA_DISABLED=true "$out/bin/cdk" bootstrap --show-template > bootstrap-template.yaml
          grep -q '^  BootstrapVersion:' bootstrap-template.yaml
          runHook postInstallCheck
        '';
      });
      ec2 = nixpkgs.lib.nixosSystem {
        modules = [
          ./nix/ec2.nix
          ({ pkgs, ... }: { services.observatory.package = package pkgs "listener"; })
        ];
      };
    in {
      nixosConfigurations.observatory = ec2;
      nixosModules.agent = ./nix/agent.nix;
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
            packages = with pkgs; [ go nodejs awscli2 (cdkCli pkgs) openssl jq python3 ];
          };
        });
    };
}
