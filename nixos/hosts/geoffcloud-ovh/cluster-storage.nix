{
  imports = [ ../../modules/cluster-storage.nix ];

  services.clusterStorage.minimumSizeGiB = 140;
}
