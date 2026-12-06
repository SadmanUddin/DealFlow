def hardened:
  .read_only == true
  and (.privileged // false | not)
  and (.cap_drop | index("ALL") != null)
  and (.cap_add // [] | length == 0)
  and (.security_opt | any(. == "no-new-privileges:true"))
  and (.volumes // [] | all(.source != "/var/run/docker.sock"))
  and (.network_mode // "" | . != "host")
  and (.pid // "" | . != "host")
  and (.cpus | tonumber > 0) and (.mem_limit | tonumber > 0) and .pids_limit > 0;
.services as $services |
  ($services | keys == ["clamav", "dealflow-backend", "dealflow-frontend", "dealflow-worker"]) and
  ($services | all(.[]; hardened)) and
  ($services["dealflow-backend"].image == $services["dealflow-worker"].image) and
  ($services.clamav.platform == "linux/amd64") and
  ($services.clamav.ports // [] | length == 0) and
  ($services["dealflow-worker"].ports // [] | length == 0) and
  ($services["dealflow-backend"].ports | all(.host_ip == "127.0.0.1")) and
  ($services["dealflow-frontend"].ports | all(.host_ip == "127.0.0.1")) and
  (.networks.scan.internal == true)
