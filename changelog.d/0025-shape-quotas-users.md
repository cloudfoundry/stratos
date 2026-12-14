[Features]
- The Foundational Shape diagnostics page can now measure quotas. A new
  "Quotas" measurement, with its request cost stated, shows how much of
  each org's memory quota is in use, how many orgs sit on limited or
  unlimited memory, and how many quota definitions anything uses. Usage
  is the memory of the started apps the page has already loaded, so no
  request is made per org. CF admins also see the orgs ranked by memory
  utilisation, and a list of orgs on a non-default quota that use no
  memory. A CF admin can also count users by kind: individuals, client
  credentials and system identities, read from the CF API alone (UAA is
  not read). The anonymous export and the comparison carry the quota
  tallies only; the named export adds the quota definitions, each org's
  usage against its limit and the user kind counts (#5702).
