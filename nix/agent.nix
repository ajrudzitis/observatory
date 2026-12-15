{ config, lib, pkgs, utils, ... }:
let
  cfg = config.services.observatory-agent;
  agent = pkgs.callPackage ./package.nix { component = "agent"; };
in
{
  options.services.observatory-agent = {
    enable = lib.mkEnableOption "the Observatory satellite link probe";
    endpoint = lib.mkOption {
      type = lib.types.str;
      description = "Listener DNS name and port from the CDK ProbeEndpoint output.";
    };
  };

  config = lib.mkIf cfg.enable {
    systemd.services.observatory-agent = {
      description = "Observatory satellite link probe";
      wantedBy = [ "multi-user.target" ];
      wants = [ "network-online.target" ];
      after = [ "network-online.target" ];

      serviceConfig = {
        ExecStart =
          "${agent}/bin/observatory-agent --endpoint ${utils.escapeSystemdExecArgs [ cfg.endpoint ]} "
          + "--ca-file /etc/observatory/ca.pem --token-file %d/token "
          + "--state-dir /var/lib/observatory";
        LoadCredential = "token:/etc/observatory/token";
        DynamicUser = true;
        StateDirectory = "observatory";
        StateDirectoryMode = "0700";
        Restart = "always";
        RestartSec = "2s";
      };
    };
  };
}
