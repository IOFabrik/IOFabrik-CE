package gitread

import (
	"bufio"
	"bytes"
	"compress/zlib"
	"crypto/sha1"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strconv"
	"strings"
)

// Reading problems inside this file. object turns all of them into ErrAskGit.
var (
	errMissing   = errors.New("object is missing")
	errMalformed = errors.New("object is malformed")
)

const (
	maxDeltaDepth = 4095 // The largest value of Git's pack.depth.
	maxStores     = 16   // Object folders, with the borrowed ones.
)

// object returns contents only when they have the requested kind and name.
func (r *Repo) object(name, want string) ([]byte, error) {
	id, err := objectName(name)
	if err != nil {
		return nil, err
	}
	kind, data, err := r.read(id, 0)
	if err != nil {
		return nil, askGit("%v", err)
	}
	hash := sha1.New()
	fmt.Fprintf(hash, "%s %d\x00", kind, len(data))
	hash.Write(data)
	if kind != want || !bytes.Equal(hash.Sum(nil), id) {
		return nil, askGit("object does not match its name")
	}
	return data, nil
}

// read tries every copy of an object, because a damaged copy can have an intact twin.
func (r *Repo) read(id []byte, depth int) (string, []byte, error) {
	name, failure := hex.EncodeToString(id), errMissing
	if !r.listed {
		// A new version is in the first folder. Most reads end here, before any pack is opened.
		kind, data, err := r.loose(r.objects[0], name)
		if err == nil {
			return kind, data, nil
		}
		failure = err
		if err := r.listStores(); err != nil {
			return "", nil, err
		}
	}
	for _, pack := range r.packs {
		offset, err := pack.find(id)
		if err == nil {
			var kind string
			var data []byte
			if kind, data, err = r.packed(pack, offset, depth); err == nil {
				return kind, data, nil
			}
		}
		if err != errMissing {
			failure = err
		}
	}
	for _, folder := range r.objects {
		kind, data, err := r.loose(folder, name)
		if err == nil {
			return kind, data, nil
		}
		if err != errMissing {
			failure = err
		}
	}
	return "", nil, failure
}

// listStores finds the packs of this repository and of those it borrows objects from.
func (r *Repo) listStores() error {
	r.listed = true
	for i := 0; i < len(r.objects); i++ {
		folder := r.objects[i]
		alternates, err := os.ReadFile(filepath.Join(folder, "info", "alternates"))
		if err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
		for line := range strings.Lines(string(alternates)) {
			line = strings.TrimSpace(line)
			if line == "" || line[0] == '#' {
				continue
			}
			if next := resolve(folder, line); !slices.Contains(r.objects, next) && len(r.objects) < maxStores {
				r.objects = append(r.objects, next)
			}
		}
		entries, err := os.ReadDir(filepath.Join(folder, "pack"))
		if err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
		for _, entry := range entries {
			if base, ok := strings.CutSuffix(entry.Name(), ".idx"); ok {
				r.packs = append(r.packs, &pack{base: filepath.Join(folder, "pack", base)})
			}
		}
	}
	return nil
}

// loose reads an object that has a file of its own: zlib("<kind> <size>\0<contents>").
func (r *Repo) loose(folder, name string) (string, []byte, error) {
	file, err := os.Open(filepath.Join(folder, name[:2], name[2:]))
	if errors.Is(err, os.ErrNotExist) {
		return "", nil, errMissing
	}
	if err != nil {
		return "", nil, err
	}
	defer file.Close()
	inflated, err := zlib.NewReader(file)
	if err != nil {
		return "", nil, err
	}
	defer inflated.Close()
	reader := bufio.NewReader(inflated)
	header, err := reader.ReadString(0)
	if err != nil {
		return "", nil, err
	}
	kind, length, _ := strings.Cut(strings.TrimSuffix(header, "\x00"), " ")
	size, err := strconv.ParseInt(length, 10, 64)
	if err != nil {
		return "", nil, errMalformed
	}
	data, err := r.exactly(reader, size)
	return kind, data, err
}

// exactly reads size bytes and refuses anything that follows them.
func (r *Repo) exactly(reader io.Reader, size int64) ([]byte, error) {
	if size < 0 || size > r.limit {
		return nil, fmt.Errorf("object of %d bytes", size)
	}
	data := make([]byte, size)
	if _, err := io.ReadFull(reader, data); err != nil {
		return nil, err
	}
	var extra [1]byte
	if _, err := io.ReadFull(reader, extra[:]); err != io.EOF {
		return nil, errMalformed
	}
	return data, nil
}

// pack is a version 2 index with its data file. The index holds a table with the
// number of names up to each first byte, the sorted names, checksums, 4-byte
// offsets, and 8-byte offsets for the positions that need them. Both files are
// opened when an object is first looked for. Maintenance can remove them at any
// time, and then another pack or Git has the object.
type pack struct {
	base        string // The path without its extension.
	index, data *os.File
	upTo        [256]uint32
}

const (
	packNames   = 8 + 256*4
	packTrailer = 20
)

func (p *pack) open() (err error) {
	defer func() {
		if err != nil {
			p.close()
		}
	}()
	if p.index, err = os.Open(p.base + ".idx"); err != nil {
		return err
	}
	if p.data, err = os.Open(p.base + ".pack"); err != nil {
		return err
	}
	var header [packNames]byte
	if _, err := io.ReadFull(p.index, header[:]); err != nil {
		return err
	}
	if string(header[:4]) != "\377tOc" || binary.BigEndian.Uint32(header[4:]) != 2 {
		return errMalformed
	}
	for i := range p.upTo {
		p.upTo[i] = binary.BigEndian.Uint32(header[8+i*4:])
		if i > 0 && p.upTo[i] < p.upTo[i-1] {
			return errMalformed
		}
	}
	return nil
}

func (p *pack) close() {
	for _, file := range []*os.File{p.index, p.data} {
		if file != nil {
			_ = file.Close()
		}
	}
	p.index, p.data = nil, nil
}

func (p *pack) find(id []byte) (int64, error) {
	if p.index == nil {
		if err := p.open(); err != nil {
			return 0, err
		}
	}
	first := int64(0)
	if id[0] > 0 {
		first = int64(p.upTo[id[0]-1])
	}
	total := int64(p.upTo[255])
	names := make([]byte, (int64(p.upTo[id[0]])-first)*20)
	if _, err := p.index.ReadAt(names, packNames+first*20); err != nil {
		return 0, err
	}
	at := sort.Search(len(names)/20, func(i int) bool { return bytes.Compare(names[i*20:i*20+20], id) >= 0 })
	if at*20 == len(names) || !bytes.Equal(names[at*20:at*20+20], id) {
		return 0, errMissing
	}
	var short [4]byte
	if _, err := p.index.ReadAt(short[:], packNames+total*24+(first+int64(at))*4); err != nil {
		return 0, err
	}
	offset := binary.BigEndian.Uint32(short[:])
	if offset&(1<<31) == 0 {
		return int64(offset), nil
	}
	var long [8]byte
	if _, err := p.index.ReadAt(long[:], packNames+total*28+int64(offset&^(1<<31))*8); err != nil {
		return 0, err
	}
	return int64(binary.BigEndian.Uint64(long[:])), nil
}

// packed reads a whole object, or builds it from an earlier one and a list of changes.
func (r *Repo) packed(p *pack, offset int64, depth int) (string, []byte, error) {
	info, err := p.data.Stat()
	if err != nil {
		return "", nil, err
	}
	if offset < 12 || offset >= info.Size()-packTrailer || depth > maxDeltaDepth {
		return "", nil, errMalformed
	}
	reader := bufio.NewReader(io.NewSectionReader(p.data, offset, info.Size()-packTrailer-offset))
	first, err := reader.ReadByte()
	if err != nil {
		return "", nil, err
	}
	size, more := int64(first&15), first&0x80 != 0
	for shift := 4; more; shift += 7 {
		next, err := reader.ReadByte()
		if err != nil {
			return "", nil, err
		}
		if shift > 53 {
			return "", nil, errMalformed
		}
		size |= int64(next&0x7f) << shift
		more = next&0x80 != 0
	}
	var kind string
	var base []byte
	switch first >> 4 & 7 {
	case 1:
		kind = "commit"
	case 2:
		kind = "tree"
	case 3:
		kind = "blob"
	case 6: // The base is at a distance before this object.
		distance, err := baseDistance(reader)
		if err != nil {
			return "", nil, err
		}
		if kind, base, err = r.packed(p, offset-distance, depth+1); err != nil {
			return "", nil, err
		}
	case 7: // The base has a name.
		id := make([]byte, 20)
		if _, err := io.ReadFull(reader, id); err != nil {
			return "", nil, err
		}
		if kind, base, err = r.read(id, depth+1); err != nil {
			return "", nil, err
		}
	default:
		return "", nil, errMalformed
	}
	inflated, err := zlib.NewReader(reader)
	if err != nil {
		return "", nil, err
	}
	defer inflated.Close()
	data, err := r.exactly(inflated, size)
	if err != nil || base == nil {
		return kind, data, err
	}
	data, err = r.applyDelta(base, data)
	return kind, data, err
}

func baseDistance(reader io.ByteReader) (int64, error) {
	next, err := reader.ReadByte()
	distance := int64(next & 0x7f)
	for err == nil && next&0x80 != 0 {
		if distance > 1<<48 {
			return 0, errMalformed
		}
		next, err = reader.ReadByte()
		distance = (distance+1)<<7 | int64(next&0x7f)
	}
	if err == nil && distance == 0 {
		err = errMalformed
	}
	return distance, err
}

// applyDelta follows instructions that either copy a part of base or insert new bytes.
func (r *Repo) applyDelta(base, delta []byte) ([]byte, error) {
	before, n := binary.Uvarint(delta)
	if n <= 0 || before != uint64(len(base)) {
		return nil, errMalformed
	}
	delta = delta[n:]
	after, n := binary.Uvarint(delta)
	if n <= 0 || after > uint64(r.limit) {
		return nil, errMalformed
	}
	delta = delta[n:]
	result := make([]byte, 0, after)
	for len(delta) > 0 {
		op := delta[0]
		delta = delta[1:]
		if op&0x80 == 0 {
			if op == 0 || int(op) > len(delta) {
				return nil, errMalformed
			}
			result, delta = append(result, delta[:op]...), delta[op:]
			continue
		}
		var fields [7]byte // Four bytes of offset, three of length. Zero bytes are left out.
		for i := range fields {
			if op&(1<<i) != 0 {
				if len(delta) == 0 {
					return nil, errMalformed
				}
				fields[i], delta = delta[0], delta[1:]
			}
		}
		from := uint64(binary.LittleEndian.Uint32(fields[:4]))
		length := uint64(fields[4]) | uint64(fields[5])<<8 | uint64(fields[6])<<16
		if length == 0 {
			length = 1 << 16
		}
		if from+length > uint64(len(base)) || uint64(len(result))+length > after {
			return nil, errMalformed
		}
		result = append(result, base[from:from+length]...)
	}
	if uint64(len(result)) != after {
		return nil, errMalformed
	}
	return result, nil
}
