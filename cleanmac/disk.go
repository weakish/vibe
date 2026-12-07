package main

import (
	"math"
	"syscall"
)

func volumeUsage(path string) (total, avail int64, err error) {
	var st syscall.Statfs_t
	if err = syscall.Statfs(path, &st); err != nil {
		return 0, 0, err
	}
	bsize := int64(st.Bsize)
	return blocksToBytes(uint64(st.Blocks), bsize), blocksToBytes(uint64(st.Bavail), bsize), nil
}

func blocksToBytes(blocks uint64, bsize int64) int64 {
	if bsize <= 0 || blocks == 0 {
		return 0
	}
	bs := uint64(bsize)
	if blocks > uint64(math.MaxInt64)/bs {
		return math.MaxInt64
	}
	return int64(blocks * bs)
}
