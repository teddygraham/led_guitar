# Host-side tests for firmware/lib. Plain g++/clang++, no PlatformIO needed.
#   make -C firmware/test/host          build and run the tests
#   make -C firmware/test/host wavs     write example placeholder WAVs to build/
#   make -C firmware/test/host capture  test the M1 capture protocol and recorder tool
CXX ?= g++
CXXFLAGS ?= -O2 -g
CXXFLAGS += -std=c++11 -Wall -Wextra -I../../lib/note_checker -I../../lib/capture
# The core must stay single-precision: the ESP32-S3 FPU has no doubles.
CORE_FLAGS = -Wdouble-promotion -Wfloat-conversion -Werror

BUILD = build
OBJS = $(BUILD)/note_checker.o $(BUILD)/synth.o $(BUILD)/wav.o

test: $(BUILD)/run_tests
	./$(BUILD)/run_tests $(ARGS)

wavs: $(BUILD)/make_wavs
	./$(BUILD)/make_wavs $(BUILD)

$(BUILD)/run_tests: $(BUILD)/test_main.o $(OBJS)
	$(CXX) $(CXXFLAGS) -o $@ $^ -lm

$(BUILD)/make_wavs: $(BUILD)/make_wavs.o $(BUILD)/synth.o $(BUILD)/wav.o
	$(CXX) $(CXXFLAGS) -o $@ $^ -lm

# Simulated capture device plus the recorder tool's self-test (needs python3).
capture: $(BUILD)/capture_sim $(BUILD)/run_tests
	python3 ../../../tools/m1_rig/record.py selftest

$(BUILD)/capture_sim: $(BUILD)/capture_sim.o $(BUILD)/capture.o $(BUILD)/synth.o
	$(CXX) $(CXXFLAGS) -o $@ $^ -lm

$(BUILD)/capture.o: ../../lib/capture/capture.cpp ../../lib/capture/capture.h | $(BUILD)
	$(CXX) $(CXXFLAGS) $(CORE_FLAGS) -c -o $@ $<

$(BUILD)/capture_sim.o: capture_sim.cpp synth.h ../../lib/capture/capture.h | $(BUILD)
	$(CXX) $(CXXFLAGS) -c -o $@ $<

$(BUILD)/note_checker.o: ../../lib/note_checker/note_checker.cpp ../../lib/note_checker/note_checker.h | $(BUILD)
	$(CXX) $(CXXFLAGS) $(CORE_FLAGS) -c -o $@ $<

$(BUILD)/%.o: %.cpp synth.h wav.h ../../lib/note_checker/note_checker.h | $(BUILD)
	$(CXX) $(CXXFLAGS) -c -o $@ $<

$(BUILD):
	mkdir -p $(BUILD)

clean:
	rm -rf $(BUILD)

.PHONY: test wavs capture clean
