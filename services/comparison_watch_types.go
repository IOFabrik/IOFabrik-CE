package services

// ComparisonWatchState separates capture sequencing from verified input changes.
type ComparisonWatchState struct {
	LeaseID  string `json:"leaseId"`
	State    string `json:"state"` // watching, unavailable, released
	Revision string `json:"revision"`
	Identity string `json:"identity"`
	Error    string `json:"error"`
	Changed  bool   `json:"changed"`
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
