export type CentralityMetric =
  | 'degree'
  | 'inDegree'
  | 'outDegree'
  | 'betweenness'
  | 'closeness'
  | 'pagerank';

export type EgoDirection = 'all' | 'incoming' | 'outgoing';

export interface PathQueryOptions {
  sourceId: string;
  targetId: string;
  directed: boolean;
  allowedTypeIds?: string[];
  weightPropertyKey?: string | null;
  maxPaths?: number;
}

export interface PathResult {
  nodeIds: string[];
  edgeIds: string[];
  hops: number;
  totalWeight: number;
}

export interface NodeMetricScores {
  degree: number;
  inDegree: number;
  outDegree: number;
  betweenness: number;
  closeness: number;
  pagerank: number;
}

export interface CentralitySummary {
  scores: Record<string, NodeMetricScores>;
  normalized: Record<CentralityMetric, Record<string, number>>;
  min: Record<CentralityMetric, number>;
  max: Record<CentralityMetric, number>;
}

export interface CommunityInfo {
  id: number;
  label: string;
  color: string;
  nodeIds: string[];
  internalEdges: number;
  externalEdges: number;
}

export interface CommunityResult {
  communities: CommunityInfo[];
  nodeCommunityMap: Record<string, number>;
  modularity: number;
}

export interface BridgeEdge {
  connectionId: string;
  sourcePersonId: string;
  targetPersonId: string;
}

export interface DuplicateCandidate {
  personAId: string;
  personBId: string;
  similarity: number;
  reason: string;
}

export interface GraphHealthSummary {
  nodeCount: number;
  edgeCount: number;
  connectedComponents: number;
  components: string[][];
  density: number;
  averageDegree: number;
  averagePathLength: number | null;
  diameter: number;
  isolatedPersonIds: string[];
  leafPersonIds: string[];
  articulationPointIds: string[];
  bridges: BridgeEdge[];
  duplicates: DuplicateCandidate[];
}

export interface EgoNetworkResult {
  centerPersonId: string;
  maxHops: number;
  direction: EgoDirection;
  distances: Record<string, number>;
  nodeIds: string[];
  edgeIds: string[];
}
