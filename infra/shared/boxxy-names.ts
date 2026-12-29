// boxxy's namespace and StatefulSet, which the cluster declares and the BoxxyDown rule watches, and
// the impd token that runs its review imps
export const boxxyNames = {
  namespace: 'boxxy',
  statefulSet: 'boxxy',

  // the server's container, whose log files the cluster's Alloy reads the alert feed's polls from
  container: 'boxxy',

  // the one impd project the token manages, which holds the review imps and nothing else
  reviewsProject: 'reviews',

  // Pulumi retains the old token. Give it a new name whenever you change its grants.
  token: 'boxxy-reviews',
} as const;
