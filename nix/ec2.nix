{ config, lib, modulesPath, pkgs, ... }:
{
  imports = [
    "${modulesPath}/profiles/minimal.nix"
    "${modulesPath}/../maintainers/scripts/ec2/amazon-image.nix"
  ];

  options.services.observatory.package = lib.mkOption {
    type = lib.types.package;
    description = "Observatory listener executable package.";
  };

  config = {
    nixpkgs.hostPlatform = "x86_64-linux";
    networking.hostName = "observatory";
    networking.firewall.allowedTCPPorts = [ 8443 ];
    ec2.efi = true;

    services.openssh.enable = lib.mkForce false;
    services.amazon-ssm-agent.enable = lib.mkForce false;
    services.getty.autologinUser = lib.mkForce null;
    virtualisation.amazon-init.enable = false;

    systemd.services.observatory = {
      description = "Observatory TLS probe listener";
      wantedBy = [ "multi-user.target" ];
      wants = [ "network-online.target" ];
      after = [ "network-online.target" ];
      path = [ pkgs.awscli2 ];
      environment = {
        AWS_MAX_ATTEMPTS = "2";
        AWS_EC2_METADATA_V1_DISABLED = "true";
      };
      serviceConfig = {
        ExecStart = "${config.services.observatory.package}/bin/observatory-listener --ec2";
        DynamicUser = true;
        Restart = "always";
        RestartSec = "5s";
        PrivateTmp = true;
        ProtectSystem = "strict";
        ProtectHome = true;
        NoNewPrivileges = true;
        UMask = "0077";
      };
      startLimitIntervalSec = 0;
    };

    system.stateVersion = "26.05";
  };
}
