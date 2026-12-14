[Features]
- The Foundational Shape diagnostics page can now measure app
  lifecycles. A new "App lifecycle" measurement, with its request cost
  stated, shows the buildpack, docker and cnb split, how many apps pin
  their buildpacks against detecting them, and which buildpacks apps
  were actually staged with. Buildpacks defined but used by no app join
  the dead-weight lists, and apps by stack is shown as a share bar. CF
  admins also see the buildpacks ranked by name and the apps not on the
  default stack. The anonymous export and the comparison carry the
  tallies only, with buildpacks the foundation does not define folded
  into one entry (#5702).
