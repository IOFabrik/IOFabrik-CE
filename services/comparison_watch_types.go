package services

// ComparisonWatchState is metadata-only monitoring evidence, never PLC delivery.
type ComparisonWatchState struct {
	LeaseID  string `json:"leaseId"`
	State    string `json:"state"` // watching, unavailable, released
	Revision string `json:"revision"`
	Identity string `json:"identity"`
	Error    string `json:"error"`
}
type ComparisonWatchBaseline struct {
	LeaseID  string `json:"leaseId"`
	Revision string `json:"revision"`
	Identity string `json:"identity"`
}

type ComparisonSourceKind string

const (
	ComparisonSourceFile        ComparisonSourceKind = "file"
	ComparisonSourceLFSPointer  ComparisonSourceKind = "lfs-pointer"
	ComparisonSourceUnavailable ComparisonSourceKind = "unavailable"
	ComparisonSourceAbsent      ComparisonSourceKind = "absent"
)
